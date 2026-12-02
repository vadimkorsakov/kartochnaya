const { defineConfig } = require('@playwright/test');
const { resolve } = require('node:path');
const app = resolve(__dirname, '../..');

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '**/browser.spec.cjs',
  outputDir: './dist/browser',
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {},
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
  },
  webServer: { command: 'node scripts/test-server.mjs', cwd: app, url: 'http://127.0.0.1:4173' },
});
