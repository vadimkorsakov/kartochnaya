const { defineConfig } = require('@playwright/test');
const base = require('./playwright.config');
module.exports = defineConfig({
  ...base,
  testMatch: ['**/netlify.spec.js', '**/native-document.smoke.spec.js', '**/mobile-rich-text-preview.spec.js', '**/cloud-library.spec.js', '**/cloud-sync-c5.spec.js', '**/cloud-revision-history.spec.js', '**/cloud-c62-resources.spec.js', '**/cloud-c621-ux.spec.js', '**/cloud-c625-r4.spec.js', '**/cloud-c63-hardening.spec.js', '**/cloud-c63b-drive-auth.spec.js', '**/cloud-c7c-figma-batch.spec.js', '**/google-drive.spec.js', '**/yandex-disk.spec.js', '**/cloud-backup.spec.js'],
  fullyParallel: false, workers: 1, timeout: 60_000,
  outputDir: 'test-results/netlify',
  reporter: [['list'], ['json', { outputFile: 'test-results/netlify-results.json' }]],
  use: { ...base.use, baseURL: 'http://127.0.0.1:4174' },
  webServer: { command: 'node scripts/netlify-test-server.mjs', url: 'http://127.0.0.1:4174', reuseExistingServer: false },
  projects: [{ name: 'netlify', use: { browserName: 'chromium' } }],
});
