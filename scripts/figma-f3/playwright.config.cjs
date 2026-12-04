const { defineConfig } = require('@playwright/test');
const { resolve } = require('node:path');
const app = resolve(__dirname, '../..');

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '**/*browser.spec.cjs',
  outputDir: '../../test-results/figma-f3',
  workers: 1,
  timeout: 45_000,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {} } },
    { name: 'firefox', use: { browserName: 'firefox' } },
  ],
  webServer: { command: 'node scripts/test-server.mjs', cwd: app, url: 'http://127.0.0.1:4173' },
});
