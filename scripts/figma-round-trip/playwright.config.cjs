const { defineConfig } = require('@playwright/test');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(root, '.cache/ms-playwright');
const chromium = { browserName: 'chromium', launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {} };

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '**/*.spec.cjs',
  outputDir: '../../test-results/figma-round-trip',
  workers: 2,
  use: { baseURL: 'http://127.0.0.1:4173', acceptDownloads: true, viewport: { width: 1280, height: 900 } },
  projects: [
    { name: 'chromium', use: chromium },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'standalone', use: chromium },
  ],
  webServer: { command: 'node scripts/test-server.mjs', cwd: root, url: 'http://127.0.0.1:4173' },
});
