// Runs stock main Playwright mobile regression specs against either mobile.html or work/stock-main.html.
// Usage: node regression.cjs <mainDir> [d4m|stock] [spec args...]
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const mainDir = path.resolve(process.argv[2] || 'E:/Development/kartochnaya');
const mode = process.argv[3] === 'stock' ? 'stock' : 'd4m';
const extraArgs = process.argv.slice(4);
const htmlFile = mode === 'stock' ? path.resolve(__dirname, 'work/stock-main.html') : path.resolve(__dirname, 'mobile.html');
const workDir = path.resolve(__dirname, 'work/checks-' + mode + (process.env.R1_ROUTE ? '-verified' : ''));

fs.mkdirSync(workDir, { recursive: true });
fs.cpSync(path.join(mainDir, 'tests/fixtures'), path.join(workDir, 'fixtures'), { recursive: true });

const defaultSpecs = [
  'mobile-inline-text.spec.js',
  'mobile-text-routing.spec.js',
  'mobile-text-m16.spec.js',
  'mobile-text-m16-android.spec.js',
  'mobile-rich-text-app.spec.js',
  'mobile-document-tabs.spec.js',
  'crop-overlay-controls.spec.js',
  'inline-wysiwyg.spec.js',
];

for (const file of ['helpers.js', ...defaultSpecs]) {
  let src = fs.readFileSync(path.join(mainDir, 'tests', file), 'utf8').replaceAll('\r\n','\n');
  // Route the existing tests through the mobile controls visible in R1.
  // Keep the original suite available for a direct baseline comparison.
  if (mode === 'd4m' && process.env.R1_ROUTE) {
    if (file === 'helpers.js') src = src.replace(
      `await page.locator('#documentTabsMenuToggle').click();
    await page.locator('#documentTabsMenuExport').click();`,
      `if (await page.locator('#mobilePrimary [data-mobile=settings]').isVisible()) {
      await page.locator('#mobilePrimary [data-mobile=settings]').click();
    } else {
      await page.locator('#documentTabsMenuExport').evaluate(btn=>btn.click());
    }`
    );
    if (file === 'mobile-rich-text-app.spec.js') src = src.replaceAll(
      `await page.locator('#documentTabsMenuToggle').tap();
 await page.locator('#documentTabsMenuSettings').tap();`,
      `await page.locator('#documentTabsHome').tap();
 await page.locator('[data-home-nav=settings]').tap();`
    ).replaceAll(`await page.locator('#documentTabsMenuToggle').tap();
  await page.locator('#documentTabsMenuSettings').tap();`,
      `await page.locator('#documentTabsHome').tap();
  await page.locator('[data-home-nav=settings]').tap();`);
  }
  fs.writeFileSync(
    path.join(workDir, file),
    src
      .replaceAll('kartochnaya_local_v1', 'design4m_lab_v1')
      .replaceAll("'kartochnaya-mobile-text-editor'", "'design4m:kartochnaya-mobile-text-editor'")
  );
}

const prefMod = path.join(mainDir, 'src/editor/mobile-rich-text/preference.mjs');
if (fs.existsSync(prefMod)) {
  const m = fs.readFileSync(prefMod, 'utf8').match(/mobileTextEditorDefault\s*=\s*['"]([^'"]+)['"]/);
  if (m) process.env.KARTOCHNAYA_M3_TEST_DEFAULT = m[1];
}

const server = http.createServer((req, res) => {
  if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  fs.createReadStream(htmlFile).pipe(res);
});

server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  const pwCli = require.resolve('@playwright/test/cli', { paths: [mainDir, __dirname] });
  fs.writeFileSync(
    path.join(workDir, 'pw.cjs'),
    `module.exports={outputDir:'./test-results',workers:2,timeout:45000,expect:{timeout:7000},use:{locale:'ru-RU',baseURL:'http://127.0.0.1:${port}'},projects:[{name:'chromium'}]}`
  );
  const args = ['test', '-c', 'pw.cjs', '--reporter=list', ...(extraArgs.length ? extraArgs : defaultSpecs)];
  console.log(`Running ${mode} (${path.basename(htmlFile)}) -> ${args.slice(4).join(' ')}`);
  const child = spawn(process.execPath, [pwCli, ...args], {
    stdio: 'inherit',
    cwd: workDir,
    env: { ...process.env, NODE_PATH: path.join(mainDir, 'node_modules') },
  });
  child.on('exit', code => {
    server.close();
    process.exitCode = code;
  });
});
