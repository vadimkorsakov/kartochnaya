import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { register } from 'node:module';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import {
  inspectBatchArchive,
  validateBatchPackages,
} from '../../src/editor/figma-batch-container.mjs';
import { resolveCalendarBucket } from '../../src/editor/figma-batch-calendar.mjs';

register(new URL('./ts-loader.mjs', import.meta.url).href);
const { mockHost } = await import('../../integrations/figma/test/host.mjs');
const { applyBatchDocument, createBatchSession, inspectBatchState } = await import('../../integrations/figma/src/batch-controller.ts');

async function launchChromium() {
  const configured = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (configured) return chromium.launch({ executablePath: configured });
  try {
    return await chromium.launch();
  } catch (error) {
    if (!String(error?.message || '').includes("Executable doesn't exist")) throw error;
    const candidates = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ];
    const found = candidates.find(p => existsSync(p));
    if (!found) throw error;
    return chromium.launch({ executablePath: found });
  }
}

const rootDir = resolve(import.meta.dirname, '../..');
const builtHtmlPath = resolve(rootDir, 'dist/kartochnaya.html');
const htmlBytes = await readFile(builtHtmlPath);

const server = createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    res.setHeader('content-type', 'text/html; charset=utf-8').end(htmlBytes);
    return;
  }
  res.writeHead(404).end();
});

await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

let browser;
try {
  browser = await launchChromium();
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(25_000);
  const errors = [];
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
  page.on('console', msg => {
    const sw404 = msg.text() === 'A bad HTTP response code (404) was received when fetching the script.';
    if (msg.type() === 'error' && !msg.location().url.endsWith('/favicon.ico') && !sw404) {
      errors.push(`console: ${msg.text()}`);
    }
  });

  await page.goto(baseUrl);
  await page.locator('#homeScreen').waitFor({ state: 'visible' });

  // 0. Create a clean project ("Проект 1") so no starter sample doc interferes
  await page.locator('#createProjectBtn').click();
  await page.locator('#activeProjectName').filter({ hasText: 'Проект 1' }).waitFor();

  // 1. Create a template in Home -> Шаблоны
  await page.locator('#createTemplateBtn').click();
  await page.locator('#newDocTitle').fill('Шаблон C7b');
  await page.locator('#newDocW').fill('1080');
  await page.locator('#newDocH').fill('1350');
  await page.locator('#confirmNewDoc').click();
  await page.locator('#app').waitFor({ state: 'visible' });
  await page.locator('#saveStatus').filter({ hasText: 'Сохранено на этом устройстве' }).waitFor();
  await page.locator('#documentTabsHome').click();

  // 2. Create a single card and a 2-slide series card in Home -> Карточки
  await page.locator('.project-tabs .tab[data-filter="card"]').click();
  await page.locator('#createTemplateBtn').click();
  await page.locator('#newDocTitle').fill('Карточка C7b');
  await page.locator('#newDocW').fill('1080');
  await page.locator('#newDocH').fill('1080');
  await page.locator('#confirmNewDoc').click();
  await page.locator('#saveStatus').filter({ hasText: 'Сохранено на этом устройстве' }).waitFor();
  await page.locator('#documentTabsHome').click();

  await page.locator('.project-tabs .tab[data-filter="card"]').click();
  await page.locator('#createTemplateBtn').click();
  await page.locator('#newDocTitle').fill('Серия C7b');
  await page.locator('#newDocW').fill('1080');
  await page.locator('#newDocH').fill('1350');
  await page.locator('#confirmNewDoc').click();
  await page.locator('#seriesSidebarAdd').click();
  await page.locator('#seriesNewWidth').fill('1080');
  await page.locator('#seriesNewHeight').fill('1920');
  await page.locator('#seriesCreateBlank').click();
  await page.locator('#sizeLabel').filter({ hasText: '1080 × 1920 px' }).waitFor();
  await page.locator('#saveStatus').filter({ hasText: 'Сохранено на этом устройстве' }).waitFor();
  await page.locator('#documentTabsHome').click();

  // 3. Navigate to Export pane and verify batch button next to #homeFigmaExportBtn
  await page.locator('[data-home-nav="export"]').click();
  await page.locator('#homeExportPane').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#homeFigmaExportBtn').isVisible(), true);
  assert.equal(await page.locator('#homeFigmaBatchExportBtn').isVisible(), true);
  assert.match(await page.locator('#homeFigmaBatchExportBtn').textContent(), /Бэкап в Figma/);

  // 4. Open Batch Export dialog and verify P3 single dark scrollbar layout
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  assert.match(await page.locator('#figmaBatchExportDialog').textContent(), /Экспортируются сохранённые версии документов/);
  const scrollMetrics = await page.locator('#figmaBatchExportDialog').evaluate(dialog => {
    const dialogStyle = getComputedStyle(dialog);
    const contentStyle = getComputedStyle(dialog.querySelector('.backup-content'));
    const statusStyle = getComputedStyle(dialog.querySelector('.backup-status'));
    return {
      colorScheme: dialogStyle.colorScheme,
      dialogOverflow: dialogStyle.overflow,
      contentOverflowY: contentStyle.overflowY,
      statusOverflowY: statusStyle.overflowY,
    };
  });
  assert.match(scrollMetrics.colorScheme, /dark/);
  assert.equal(scrollMetrics.dialogOverflow, 'hidden');
  assert.equal(scrollMetrics.contentOverflowY, 'auto');
  assert.equal(scrollMetrics.statusOverflowY, 'hidden');

  // Default shows cards only (2 items)
  assert.equal(await page.locator('#figmaBatchList .fb-item').count(), 2);

  // Enable templates -> 4 items (starter template + Шаблон C7b + Карточка C7b + 2-slide Серия C7b)
  await page.locator('#figmaBatchIncludeTemplates').check();
  assert.equal(await page.locator('#figmaBatchList .fb-item').count(), 4);

  // Search filter
  await page.locator('#figmaBatchSearch').fill('Серия');
  assert.equal(await page.locator('#figmaBatchList .fb-item').count(), 1);
  await page.locator('#figmaBatchSearch').fill('');
  assert.equal(await page.locator('#figmaBatchList .fb-item').count(), 4);

  // Clear selection then select all visible
  await page.locator('#figmaBatchClearSelection').click();
  assert.match(await page.locator('#figmaBatchCounter').textContent(), /Выбрано: 0 док\. · 0 холстов/);
  assert.equal(await page.locator('#figmaBatchRunBtn').isDisabled(), true);

  await page.locator('#figmaBatchSelectVisible').click();
  assert.match(await page.locator('#figmaBatchCounter').textContent(), /Выбрано: 4 док\. · 5 холстов/);
  assert.equal(await page.locator('#figmaBatchRunBtn').isEnabled(), true);

  // 5. Build .kartobatch and download
  await page.locator('#figmaBatchRunBtn').click();
  await page.locator('#figmaBatchResultsSection').waitFor({ state: 'visible' });
  assert.match(await page.locator('#figmaBatchResultsSummary').textContent(), /Сформировано архивов: 1 · Документов: 4 · Холстов: 5/);

  const dlPromise = page.waitForEvent('download');
  const dlBtn = page.locator('#figmaBatchPartsList button').first();
  await dlBtn.click();
  const download = await dlPromise;
  assert.match(download.suggestedFilename(), /\.kartobatch$/);
  assert.equal(await dlBtn.isDisabled(), true);
  assert.match(await dlBtn.textContent(), /память освобождена/);
  const dlStream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of dlStream) chunks.push(chunk);
  const batchBytes = new Uint8Array(Buffer.concat(chunks));

  // 6. Validate downloaded .kartobatch using C7a container validator
  const inspected = inspectBatchArchive(batchBytes);
  await validateBatchPackages(inspected);
  assert.equal(inspected.manifest.documents.length, 4);
  const seriesEntry = inspected.manifest.documents.find(d => d.title === 'Серия C7b');
  assert.equal(seriesEntry.isSeries, true);
  assert.equal(seriesEntry.slideCount, 2);

  // 7. Run through C7a mockHost and construct JSON report
  const host = mockHost();
  const preview = await inspectBatchState(host.api, {
    kind: 'batch-inspect',
    project: inspected.manifest.project,
    policy: 'keep-new-revision',
    documents: inspected.manifest.documents.map(d => ({
      documentId: d.documentId,
      revisionId: d.revisionId,
      contentFingerprint: d.contentFingerprint,
    })),
  });
  assert.equal(preview.counts.newCount, 4);

  const session = await createBatchSession(host.api, {
    kind: 'batch-begin',
    jobId: inspected.manifest.jobId,
    project: inspected.manifest.project,
    grouping: inspected.manifest.grouping.mode,
    policy: 'keep-new-revision',
    bindProject: true,
    stopOnError: false,
    totalDocuments: inspected.manifest.documents.length,
  });

  const docReports = [];
  for (let i = 0; i < inspected.manifest.documents.length; i++) {
    const doc = inspected.manifest.documents[i];
    const bucket = resolveCalendarBucket(doc, inspected.manifest.grouping.mode, inspected.manifest.grouping.utcOffsetMinutes);
    const pkgBytes = inspected.packages.get(doc.packagePath);
    const res = await applyBatchDocument(host.api, session, {
      kind: 'batch-doc-start',
      docIndex: i,
      documentId: doc.documentId,
      title: doc.title,
      docKind: doc.kind,
      isSeries: doc.isSeries,
      revisionId: doc.revisionId,
      contentFingerprint: doc.contentFingerprint,
      bucketKey: bucket.bucketKey,
      bucketLabel: bucket.bucketLabel,
      parentKey: bucket.parentKey ?? undefined,
      parentLabel: bucket.parentLabel ?? undefined,
      slideCount: doc.slideCount,
      size: pkgBytes.length,
      sha: doc.packageSha256,
      acceptWarnings: true,
    }, pkgBytes, { aborted: false }, () => {});
    assert.equal(res.status, 'imported');
    docReports.push({
      docIndex: i,
      documentId: doc.documentId,
      title: doc.title,
      revisionId: doc.revisionId,
      outcome: 'imported',
      frameCount: res.frameCount,
      diagnostics: res.diagnostics,
    });
  }

  // 8. Return to selection & upload C7a JSON report inside KARTOCHNAYA UI
  await page.locator('#figmaBatchNewRunBtn').click();
  await page.locator('#figmaBatchSelectSection').waitFor({ state: 'visible' });
  // Before report upload, documents are downloaded but NOT confirmed -> still shown in new-and-changed
  assert.equal(await page.locator('#figmaBatchList .fb-item').count(), 4);
  assert.match(await page.locator('#figmaBatchList').textContent(), /Скачан \(не подтверждён\)/);

  const reportPayload = Buffer.from(JSON.stringify({
    jobId: inspected.manifest.jobId,
    projectId: inspected.manifest.project.id,
    status: 'completed',
    documents: docReports,
  }, null, 2));
  await page.locator('#figmaBatchReportInput').setInputFiles({
    name: `kartochnaya-batch-${inspected.manifest.jobId}.json`,
    mimeType: 'application/json',
    buffer: reportPayload,
  });
  await page.locator('#figmaBatchReportStatus').filter({ hasText: 'импортировано 4' }).waitFor();

  // Confirmed documents are now excluded from 'new-and-changed', and marked confirmed in 'manual'
  assert.equal(await page.locator('#figmaBatchList .fb-item').count(), 0);
  await page.locator('#figmaBatchMode').selectOption('manual');
  assert.equal(await page.locator('#figmaBatchList .fb-item').count(), 4);
  assert.match(await page.locator('#figmaBatchList').textContent(), /Подтверждён в Figma/);

  // 9. Verify mutual exclusion with single-doc Figma dialog (both directions)
  await page.locator('#homeExportDocument').selectOption({ index: 1 });
  await page.locator('#homeFigmaExportBtn').evaluate(btn => btn.click());
  assert.equal(await page.locator('#figmaExchangeDialog').evaluate(d => d.open), false);
  assert.match(await page.locator('#toast').textContent(), /Операция с Figma уже открыта/);

  await page.locator('#figmaBatchClose').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'hidden' });

  await page.locator('#homeFigmaExportBtn').click();
  await page.locator('#figmaExchangeDialog').waitFor({ state: 'visible' });
  await page.locator('#homeFigmaBatchExportBtn').evaluate(btn => btn.click());
  assert.equal(await page.locator('#figmaBatchExportDialog').evaluate(d => d.open), false);
  assert.match(await page.locator('#toast').textContent(), /Завершите или отмените текущую операцию с Figma/);
  await page.locator('#figmaExchangeClose').click();
  await page.locator('#figmaExchangeDialog').waitFor({ state: 'hidden' });

  // 10. Mobile viewport usability (390x844)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#homeFigmaBatchExportBtn').click();
  await page.locator('#figmaBatchExportDialog').waitFor({ state: 'visible' });
  const mobileMetrics = await page.locator('#figmaBatchExportDialog').evaluate(dialog => {
    const content = dialog.querySelector('.backup-content');
    const rect = dialog.getBoundingClientRect();
    return {
      dialogWidth: rect.width,
      viewportWidth: window.innerWidth,
      contentOverflow: content.scrollWidth - content.clientWidth,
    };
  });
  assert.ok(mobileMetrics.dialogWidth <= mobileMetrics.viewportWidth);
  assert.ok(mobileMetrics.contentOverflow <= 2, `Unexpected mobile horizontal overflow: ${mobileMetrics.contentOverflow}`);
  await page.locator('#figmaBatchClose').click();

  assert.deepEqual(errors, []);
  console.log('C7b browser end-to-end test passed (desktop + C7a mockHost + report upload + mobile 390x844)');
} finally {
  await browser?.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
