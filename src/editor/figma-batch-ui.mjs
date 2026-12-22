import { describeExchangeDiagnostic, exchangeDiagnosticLevel } from '../exchange/adapters/kartochnaya-diagnostics.mjs';
import { detectUserTimeZone } from './figma-batch-calendar.mjs';
import {
  assembleBatchParts,
  DOC_PREP_STATUS,
  prepareBatchDocuments,
  releaseAssembledParts,
  releasePreparedItems,
  resolveBatchMemoryBudget,
} from './figma-batch-exporter.mjs';
import {
  FILTER_MODES,
  filterBatchDocuments,
  PERIOD_PRESETS,
  summarizeSelection,
} from './figma-batch-filter.mjs';
import {
  BATCH_DOC_STATUS,
  BATCH_DOC_STATUS_LABELS,
  BATCH_HISTORY_STORAGE_KEY,
  loadBatchHistory,
  markJobDownloaded,
  recordBuiltJob,
  saveBatchHistory,
  getUnconfirmedDocumentIds,
} from './figma-batch-history.mjs';
import {
  applyFigmaBatchReport,
  parseAndValidateFigmaReport,
} from './figma-batch-report.mjs';
import {
  assertCloudBinding,
  captureCloudBinding,
  createCloudBatchSource,
} from './figma-batch-cloud-source.mjs';
import { createLocalBatchSource } from './figma-batch-source.mjs';

const STYLE_ID = 'figmaBatchExportStyle';
const BUTTON_ID = 'homeFigmaBatchExportBtn';
const DIALOG_ID = 'figmaBatchExportDialog';

const BATCH_CSS = `
#${DIALOG_ID} { color-scheme: dark; width: min(860px, calc(100% - 24px)); height: min(760px, calc(100dvh - 24px)); overflow: hidden; }
#${DIALOG_ID} .backup-content { overflow-y: auto; overflow-x: hidden; scrollbar-width: thin; scrollbar-color: #6a5f82 #201e29; }
#${DIALOG_ID} .backup-content::-webkit-scrollbar { width: 8px; height: 8px; }
#${DIALOG_ID} .backup-content::-webkit-scrollbar-track { background: #201e29; border-radius: 999px; }
#${DIALOG_ID} .backup-content::-webkit-scrollbar-thumb { background: #6a5f82; border-radius: 999px; border: 2px solid #201e29; }
#${DIALOG_ID} .backup-content::-webkit-scrollbar-thumb:hover { background: #8577a3; }
#${DIALOG_ID} .backup-status { overflow: hidden; max-height: none; min-height: 0; padding: 8px 24px; }
#${DIALOG_ID} .fb-notice { margin: 0 0 12px; padding: 10px 12px; border: 1px solid #594b72; border-radius: 10px; background: #22202d; color: #e8defc; font-size: 13px; }
#${DIALOG_ID} .fb-cloud-bar { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; margin: 0 0 10px; padding: 8px 12px; border: 1px solid #484554; border-radius: 8px; background: #22202b; font-size: 12px; color: #d8c8f7; min-width: 0; }
#${DIALOG_ID} .fb-cloud-bar .fb-cloud-status { min-width: 0; flex: 1 1 200px; overflow-wrap: anywhere; }
#${DIALOG_ID} .fb-cloud-bar .btn { min-height: 32px; padding: 4px 10px; }
#${DIALOG_ID} .fb-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; margin-bottom: 10px; }
#${DIALOG_ID} .fb-field { display: grid; gap: 4px; min-width: 0; }
#${DIALOG_ID} .fb-field label { display: block; min-height: 0; font-size: 12px; color: #cfc9df; }
#${DIALOG_ID} .fb-field select, #${DIALOG_ID} .fb-field input { margin: 0; }
#${DIALOG_ID} .fb-checks { display: flex; flex-wrap: wrap; gap: 8px 16px; margin-bottom: 10px; }
#${DIALOG_ID} .fb-checks label { min-height: 36px; gap: 8px; cursor: pointer; }
#${DIALOG_ID} .fb-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 10px 0; }
#${DIALOG_ID} .fb-toolbar .btn { min-height: 36px; padding: 6px 10px; }
#${DIALOG_ID} .fb-counter { margin-left: auto; font-size: 13px; font-weight: 600; color: #e2d4ff; }
#${DIALOG_ID} .fb-list { list-style: none; padding: 0; margin: 0; border: 1px solid #484554; border-radius: 10px; overflow: visible; }
#${DIALOG_ID} .fb-item { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border-bottom: 1px solid #3c3948; }
#${DIALOG_ID} .fb-item:last-child { border-bottom: 0; }
#${DIALOG_ID} .fb-item label { display: flex; gap: 10px; align-items: flex-start; width: 100%; min-height: 0; cursor: pointer; }
#${DIALOG_ID} .fb-item-main { min-width: 0; flex: 1; display: grid; gap: 3px; }
#${DIALOG_ID} .fb-item-title { font-weight: 600; overflow-wrap: anywhere; }
#${DIALOG_ID} .fb-item-meta { font-size: 12px; color: #c7c1d8; display: flex; flex-wrap: wrap; gap: 6px 12px; }
#${DIALOG_ID} .fb-badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; border: 1px solid #594f6e; background: #312d3d; color: #ece6fc; }
#${DIALOG_ID} .fb-badge-warn { border-color: #8f6b2f; background: #3b2f1d; color: #ffe0a3; }
#${DIALOG_ID} .fb-badge-ok { border-color: #3a7a57; background: #1e382b; color: #b8f5d0; }
#${DIALOG_ID} .fb-badge-err { border-color: #8c3f50; background: #3c1e26; color: #ffc2ce; }
#${DIALOG_ID} .fb-empty { padding: 18px 12px; text-align: center; color: #c7c1d8; }
#${DIALOG_ID} .fb-panel { padding: 12px; border: 1px solid #4d4760; border-radius: 10px; background: #22202b; margin-top: 10px; }
#${DIALOG_ID} .fb-panel h3 { margin: 0 0 8px; font-size: 15px; }
#${DIALOG_ID} .fb-parts { list-style: none; padding: 0; margin: 8px 0; display: grid; gap: 8px; }
#${DIALOG_ID} .fb-part-row { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; padding: 10px 12px; border: 1px solid #484554; border-radius: 8px; background: #292735; }
#${DIALOG_ID} .fb-part-info { min-width: 0; flex: 1 1 220px; overflow-wrap: anywhere; }
#${DIALOG_ID} progress { width: 100%; height: 8px; margin-top: 6px; accent-color: #aa83ed; }
#${DIALOG_ID} .fb-report-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; padding-top: 10px; border-top: 1px solid #433f50; }
#${DIALOG_ID} .fb-report-status { font-size: 12px; color: #d8c8f7; overflow-wrap: anywhere; }
#${DIALOG_ID} .fb-diag-list { margin: 8px 0 0; padding-left: 18px; font-size: 12px; color: #e2d9f5; }
@media (max-width: 640px) {
  #${DIALOG_ID} { width: calc(100% - 12px); height: calc(100dvh - 12px); }
  #${DIALOG_ID} .backup-status { padding: 8px 12px; }
  #${DIALOG_ID} .fb-grid { grid-template-columns: 1fr; }
  #${DIALOG_ID} .fb-counter { margin-left: 0; width: 100%; }
  #${DIALOG_ID} .fb-toolbar .btn { flex: 1 1 auto; }
}
`;

function injectBatchStyles() {
  if (typeof document === 'undefined') return;
  try {
    if ('adoptedStyleSheets' in document && typeof CSSStyleSheet === 'function') {
      const marker = '__kartochnayaFigmaBatchSheet';
      if (!document[marker]) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(BATCH_CSS);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        document[marker] = true;
      }
      return;
    }
  } catch {
    // Fallback to scoped <style> element below.
  }
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = BATCH_CSS;
    document.head?.append(style);
  }
}

function formatSize(bytes) {
  const mib = bytes / (1024 ** 2);
  const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 });
  return mib < 0.1 ? `${fmt.format(bytes / 1024)} КиБ` : `${fmt.format(mib)} МиБ`;
}

function formatDateRu(iso) {
  if (!iso) return 'Без даты';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Без даты';
  return new Date(ms).toLocaleDateString('ru-RU');
}

function el(tag, attrs = {}, text = '') {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = v;
    else node.setAttribute(k, String(v));
  }
  if (text) node.textContent = text;
  return node;
}

function describeArchiveBadge(archiveState) {
  if (archiveState?.state !== 'confirmed-current' &&
      archiveState?.lastAttempt?.status === BATCH_DOC_STATUS.SKIPPED_EXISTING) {
    return { text: 'Пропущен политикой (новая ревизия не выгружена)', cls: 'fb-badge fb-badge-warn' };
  }
  switch (archiveState?.state) {
    case 'confirmed-current':
      return { text: 'Подтверждён в Figma', cls: 'fb-badge fb-badge-ok' };
    case 'changed-since-confirmed':
      return { text: 'Изменён после выгрузки', cls: 'fb-badge fb-badge-warn' };
    case 'pending-confirmation':
      return {
        text: archiveState.lastAttempt?.status === BATCH_DOC_STATUS.DOWNLOADED
          ? 'Скачан (не подтверждён)'
          : 'Сформирован (не подтверждён)',
        cls: 'fb-badge fb-badge-warn',
      };
    case 'failed-last':
      return { text: 'Ошибка импорта в Figma', cls: 'fb-badge fb-badge-err' };
    default:
      return { text: 'Не выгружался', cls: 'fb-badge' };
  }
}

const LOCAL_NOTICE_TEXT = 'Экспортируются сохранённые версии документов. Перед выгрузкой сохрани изменения.';
const CLOUD_NOTICE_TEXT = 'Экспортируются сохранённые облачные ревизии Google Drive. Неотправленные локальные черновики не включаются.';

function describeDiagnosticItem(entry) {
  if (!entry) return 'Неизвестная диагностика';
  if (entry.code === 'batch-export.doc-changed-since-selection') {
    return `Документ «${entry.detail || ''}» обновился в хранилище после открытия списка — экспортирована актуальная сохранённая версия.`;
  }
  if (entry.code === 'batch-export.document-too-large') {
    return 'Пакет документа превышает 24 МиБ. Разделение batch-архива на части не уменьшает размер отдельного документа.';
  }
  if (entry.code === 'source.account-changed' || entry.code === 'source.session-changed') {
    return entry.detail || 'Облачный аккаунт или сеанс Google Drive изменился. Операция остановлена.';
  }
  if (entry.code === 'source.revision-changed') {
    return 'Документ обновился в Google Drive после выбора. Обновите список и выберите актуальную ревизию.';
  }
  if (entry.code === 'source.doc-conflict') {
    return 'Обнаружен конфликт версий документа в Google Drive. Разрешите конфликт перед экспортом.';
  }
  if (entry.code === 'source.network-unavailable') {
    return entry.detail || 'Нет подключения к Google Drive и нет проверенного локального кэша для этой ревизии.';
  }
  if (entry.code === 'source.font-missing') {
    return entry.detail || 'Необходимый шрифт отсутствует в документе, на устройстве и в облачной библиотеке.';
  }
  if (entry.code === 'source.font-load-failed') {
    return entry.detail || 'Не удалось загрузить или проверить шрифт документа.';
  }
  if (entry.code === 'source.doc-missing') {
    return entry.detail || 'Документ удалён, перенесён или недоступен в выбранном проекте.';
  }
  if (entry.code === 'source.project-mismatch') {
    return entry.detail || 'Документ больше не принадлежит выбранному проекту.';
  }
  return describeExchangeDiagnostic(entry);
}

export function installFigmaBatchExport({
  getProjects,
  getProjectId,
  getContext,
  getFonts,
  getCloudSync,
  createExport,
  download,
  report,
  isSingleOpActive = () => false,
  onActiveChange = () => {},
}) {
  injectBatchStyles();

  const localSource = createLocalBatchSource({ getProjects, getContext, getFonts });

  const existingBtn = document.getElementById(BUTTON_ID);
  const singleExportBtn = document.getElementById('homeFigmaExportBtn');
  if (!existingBtn && singleExportBtn && singleExportBtn.parentElement) {
    const batchBtn = el('button', {
      type: 'button',
      className: 'btn btn-outline',
      id: BUTTON_ID,
    }, 'Бэкап в Figma');
    singleExportBtn.after(batchBtn);
  }

  let dialog = document.getElementById(DIALOG_ID);
  if (!dialog) {
    dialog = el('dialog', {
      id: DIALOG_ID,
      className: 'backup-dialog',
      'aria-labelledby': 'figmaBatchTitle',
    });
    dialog.innerHTML = `
      <header class="backup-header">
        <h2 id="figmaBatchTitle">Пакетный бэкап в Figma (.kartobatch)</h2>
        <button class="backup-close" id="figmaBatchClose" type="button" aria-label="Закрыть">×</button>
      </header>
      <div class="backup-content">
        <p class="fb-notice" id="figmaBatchNotice">${LOCAL_NOTICE_TEXT}</p>
        <section id="figmaBatchSelectSection">
          <div id="figmaBatchCloudBar" class="fb-cloud-bar" hidden>
            <span class="fb-cloud-status" id="figmaBatchCloudStatus"></span>
            <button type="button" class="btn btn-outline" id="figmaBatchRefreshCloudBtn">Обновить каталог</button>
          </div>
          <div class="fb-grid">
            <div class="fb-field" id="figmaBatchSourceWrap" hidden>
              <label for="figmaBatchSource">Источник документов</label>
              <select id="figmaBatchSource">
                <option value="local">Локальные проекты (устройство)</option>
                <option value="cloud">Облако · Google Drive</option>
              </select>
            </div>
            <div class="fb-field">
              <label for="figmaBatchProject" id="figmaBatchProjectLabel">Локальный проект</label>
              <select id="figmaBatchProject"></select>
            </div>
            <div class="fb-field">
              <label for="figmaBatchGrouping">Группировка в Figma</label>
              <select id="figmaBatchGrouping">
                <option value="week">По неделям (ISO)</option>
                <option value="day">По дням</option>
                <option value="month">По месяцам</option>
              </select>
            </div>
            <div class="fb-field">
              <label for="figmaBatchMode">Режим отбора</label>
              <select id="figmaBatchMode">
                <option value="new-and-changed">Новые и изменённые</option>
                <option value="period">За выбранный период</option>
                <option value="manual">Ручной выбор</option>
              </select>
            </div>
            <div class="fb-field">
              <label for="figmaBatchSearch">Поиск по названию</label>
              <input id="figmaBatchSearch" type="search" placeholder="Название документа">
            </div>
          </div>
          <div id="figmaBatchPeriodRow" class="fb-grid" hidden>
            <div class="fb-field">
              <label for="figmaBatchDateField">Дата фильтра</label>
              <select id="figmaBatchDateField">
                <option value="createdAt">Дата создания</option>
                <option value="updatedAt">Дата изменения</option>
              </select>
            </div>
            <div class="fb-field">
              <label for="figmaBatchPeriodPreset">Период</label>
              <select id="figmaBatchPeriodPreset">
                <option value="today">Сегодня</option>
                <option value="last-7-days">Последние 7 дней</option>
                <option value="current-week">Текущая календарная неделя</option>
                <option value="previous-week">Предыдущая календарная неделя</option>
                <option value="current-month">Текущий месяц</option>
                <option value="custom">Произвольный диапазон</option>
              </select>
            </div>
            <div class="fb-field" id="figmaBatchFromWrap" hidden>
              <label for="figmaBatchFromDate">С даты</label>
              <input id="figmaBatchFromDate" type="date">
            </div>
            <div class="fb-field" id="figmaBatchToWrap" hidden>
              <label for="figmaBatchToDate">По дату</label>
              <input id="figmaBatchToDate" type="date">
            </div>
          </div>
          <div class="fb-checks">
            <label><input id="figmaBatchIncludeCards" type="checkbox" checked><span>Карточки и серии</span></label>
            <label><input id="figmaBatchIncludeTemplates" type="checkbox"><span>Шаблоны и серии шаблонов</span></label>
            <label id="figmaBatchUndatedWrap" hidden><input id="figmaBatchIncludeUndated" type="checkbox"><span>Показывать без даты</span></label>
          </div>
          <div class="fb-toolbar">
            <button type="button" class="btn btn-outline" id="figmaBatchSelectVisible">Выбрать видимые</button>
            <button type="button" class="btn btn-outline" id="figmaBatchSelectAllProject">Выбрать все в проекте</button>
            <button type="button" class="btn btn-outline" id="figmaBatchClearSelection">Снять выбор</button>
            <span class="fb-counter" id="figmaBatchCounter">Выбрано: 0 док. · 0 холстов</span>
          </div>
          <ul class="fb-list" id="figmaBatchList"></ul>
          <div class="fb-report-bar">
            <button type="button" class="btn btn-outline" id="figmaBatchUploadReportBtn">Загрузить отчёт Figma</button>
            <button type="button" class="btn btn-outline" id="figmaBatchRetryUnconfirmedBtn" hidden>Выбрать неподтверждённые</button>
            <input id="figmaBatchReportInput" type="file" accept=".json,application/json" hidden>
            <span class="fb-report-status" id="figmaBatchReportStatus" role="status" aria-live="polite"></span>
          </div>
        </section>
        <section id="figmaBatchPartialSection" class="fb-panel" hidden>
          <h3>Обнаружены ошибки при подготовке отдельных документов</h3>
          <p id="figmaBatchPartialSummary"></p>
          <ul id="figmaBatchPartialList" class="fb-diag-list"></ul>
          <div class="fb-toolbar">
            <button type="button" class="btn btn-outline" id="figmaBatchBackToSelectBtn">Назад к выбору</button>
            <button type="button" class="btn btn-primary" id="figmaBatchContinueReadyBtn" hidden>Собрать без ошибочных</button>
          </div>
        </section>
        <section id="figmaBatchResultsSection" class="fb-panel" hidden>
          <h3>Готовые архивы .kartobatch</h3>
          <p id="figmaBatchResultsSummary"></p>
          <ul id="figmaBatchPartsList" class="fb-parts"></ul>
          <div id="figmaBatchDeferredBox" class="fb-notice" hidden>
            <span id="figmaBatchDeferredText"></span>
            <div class="fb-toolbar">
              <button type="button" class="btn btn-primary" id="figmaBatchContinueDeferredBtn">Продолжить оставшиеся</button>
            </div>
          </div>
          <details id="figmaBatchWarningsDetails" hidden>
            <summary id="figmaBatchWarningsSummary">Предупреждения совместимости</summary>
            <ul id="figmaBatchWarningsList" class="fb-diag-list"></ul>
          </details>
          <p class="fb-report-status">Импортируйте скачанные архивы в связанном Draft-файле Figma через вкладку «Архив» плагина C7a. При необходимости загрузите JSON-отчёт плагина, чтобы отметить фактически импортированные документы.</p>
        </section>
      </div>
      <div class="backup-status">
        <div id="figmaBatchStatus" role="status" aria-live="polite"></div>
        <progress id="figmaBatchProgress" hidden value="0" max="1"></progress>
      </div>
      <footer class="backup-actions">
        <button class="btn btn-outline" id="figmaBatchCancelBtn" type="button">Закрыть</button>
        <button class="btn btn-outline" id="figmaBatchNewRunBtn" type="button" hidden>К выбору документов</button>
        <button class="btn btn-primary" id="figmaBatchRunBtn" type="button">Сформировать пакет</button>
      </footer>
    `;
    document.body.append(dialog);
  }

  const byId = id => dialog.querySelector('#' + id);
  const noticeEl = byId('figmaBatchNotice');
  const sourceWrap = byId('figmaBatchSourceWrap');
  const sourceSelect = byId('figmaBatchSource');
  const cloudBar = byId('figmaBatchCloudBar');
  const cloudStatusEl = byId('figmaBatchCloudStatus');
  const refreshCloudBtn = byId('figmaBatchRefreshCloudBtn');
  const projectLabelEl = byId('figmaBatchProjectLabel');
  const projectSelect = byId('figmaBatchProject');
  const groupingSelect = byId('figmaBatchGrouping');
  const modeSelect = byId('figmaBatchMode');
  const searchInput = byId('figmaBatchSearch');
  const periodRow = byId('figmaBatchPeriodRow');
  const dateFieldSelect = byId('figmaBatchDateField');
  const presetSelect = byId('figmaBatchPeriodPreset');
  const fromWrap = byId('figmaBatchFromWrap');
  const toWrap = byId('figmaBatchToWrap');
  const fromDateInput = byId('figmaBatchFromDate');
  const toDateInput = byId('figmaBatchToDate');
  const includeCardsCheck = byId('figmaBatchIncludeCards');
  const includeTemplatesCheck = byId('figmaBatchIncludeTemplates');
  const undatedWrap = byId('figmaBatchUndatedWrap');
  const includeUndatedCheck = byId('figmaBatchIncludeUndated');
  const selectVisibleBtn = byId('figmaBatchSelectVisible');
  const selectAllProjectBtn = byId('figmaBatchSelectAllProject');
  const clearSelectionBtn = byId('figmaBatchClearSelection');
  const counterEl = byId('figmaBatchCounter');
  const listEl = byId('figmaBatchList');
  const uploadReportBtn = byId('figmaBatchUploadReportBtn');
  const retryUnconfirmedBtn = byId('figmaBatchRetryUnconfirmedBtn');
  const reportInput = byId('figmaBatchReportInput');
  const reportStatusEl = byId('figmaBatchReportStatus');
  const selectSection = byId('figmaBatchSelectSection');
  const partialSection = byId('figmaBatchPartialSection');
  const partialSummaryEl = byId('figmaBatchPartialSummary');
  const partialListEl = byId('figmaBatchPartialList');
  const backToSelectBtn = byId('figmaBatchBackToSelectBtn');
  const continueReadyBtn = byId('figmaBatchContinueReadyBtn');
  const resultsSection = byId('figmaBatchResultsSection');
  const resultsSummaryEl = byId('figmaBatchResultsSummary');
  const partsListEl = byId('figmaBatchPartsList');
  const deferredBox = byId('figmaBatchDeferredBox');
  const deferredText = byId('figmaBatchDeferredText');
  const continueDeferredBtn = byId('figmaBatchContinueDeferredBtn');
  const warningsDetails = byId('figmaBatchWarningsDetails');
  const warningsSummary = byId('figmaBatchWarningsSummary');
  const warningsList = byId('figmaBatchWarningsList');
  const statusEl = byId('figmaBatchStatus');
  const progressEl = byId('figmaBatchProgress');
  const closeBtn = byId('figmaBatchClose');
  const cancelBtn = byId('figmaBatchCancelBtn');
  const newRunBtn = byId('figmaBatchNewRunBtn');
  const runBtn = byId('figmaBatchRunBtn');

  let session = null;
  let dialogGeneration = 0;
  let sourceGeneration = 0;
  let projectGeneration = 0;
  let loadGeneration = 0;
  let runGeneration = 0;
  let reportOpGeneration = 0;
  let activeSourceKind = 'local';
  let activeSource = localSource;
  let cloudBinding = null;
  let cloudAbortCleanup = null;
  let activeHistoryKey = BATCH_HISTORY_STORAGE_KEY;
  let projects = [];
  let projectDocs = [];
  let visibleItems = [];
  let loadedProjectId = null;
  let catalogState = 'idle';
  let selectedIds = new Set();
  let history = loadBatchHistory(undefined, activeHistoryKey);
  let pendingPartial = null;
  let generatedParts = [];
  let deferredDocIds = [];
  let lastRetryIds = [];

  const isOpen = () => Boolean(session) && dialog.open;

  function captureUiContext({
    projectId = projectSelect.value || '',
    loadGen = loadGeneration,
    runGen = runGeneration,
    runController = null,
  } = {}) {
    return Object.freeze({
      session,
      dialogGeneration,
      sourceGeneration,
      projectGeneration,
      loadGeneration: loadGen,
      runGeneration: runGen,
      runController,
      sourceKind: activeSourceKind,
      source: activeSource,
      historyKey: activeHistoryKey,
      projectId,
      binding: cloudBinding,
    });
  }

  function isUiContextCurrent(token, { checkProject = true } = {}) {
    if (!token || !session || session !== token.session) return false;
    if (dialogGeneration !== token.dialogGeneration) return false;
    if (sourceGeneration !== token.sourceGeneration) return false;
    if (activeSourceKind !== token.sourceKind || activeSource !== token.source || activeHistoryKey !== token.historyKey) {
      return false;
    }
    if (token.sourceKind === 'cloud' && cloudBinding !== token.binding) return false;
    if (checkProject && (projectGeneration !== token.projectGeneration || (projectSelect.value || '') !== token.projectId)) {
      return false;
    }
    return true;
  }

  function isActiveRun(token) {
    return Boolean(
      token &&
      isUiContextCurrent(token, { checkProject: true }) &&
      token.runGeneration === runGeneration &&
      token.runController &&
      !token.runController.signal.aborted &&
      session?.runController === token.runController,
    );
  }

  function isCatalogReadyForCurrentProject() {
    const selectedProject = projectSelect.value || '';
    return Boolean(
      session &&
      session.phase === 'select' &&
      catalogState === 'ready' &&
      loadedProjectId &&
      loadedProjectId === selectedProject,
    );
  }

  function clearCatalogState() {
    loadedProjectId = null;
    projectDocs = [];
    visibleItems = [];
    selectedIds = new Set();
    lastRetryIds = [];
  }

  function detachAndAbortLoadController(opSession = session) {
    if (!opSession?.loadController) return;
    const ctrl = opSession.loadController;
    opSession.loadController = null;
    ctrl.abort();
  }

  function detachAndAbortRunController(opSession = session) {
    if (!opSession?.runController) return;
    const ctrl = opSession.runController;
    opSession.runController = null;
    ctrl.abort();
  }

  function cancelActiveRun(message = 'Подготовка пакетного экспорта отменена. Архив не сформирован.') {
    if (!session) return;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortRunController(session);
    releaseMemoryBuffers();
    deferredDocIds = [];
    setPhase('select');
    setStatus(message);
  }

  function cancelLoading() {
    if (!session) return;
    loadGeneration++;
    projectGeneration++;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortLoadController(session);
    clearCatalogState();
    catalogState = 'cancelled';
    setPhase('select');
    renderFilteredList();
    setStatus('Загрузка списка отменена.');
  }

  function resolveCloudSync() {
    return typeof getCloudSync === 'function' ? getCloudSync() : null;
  }

  function detachCloudAbortListener() {
    if (cloudAbortCleanup) {
      cloudAbortCleanup();
      cloudAbortCleanup = null;
    }
  }

  function handleCloudContextInvalidated(reason = 'Облачный аккаунт Google Drive изменился или был отключён. Операция остановлена.') {
    if (!session || activeSourceKind !== 'cloud') return;
    sourceGeneration++;
    projectGeneration++;
    loadGeneration++;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortLoadController(session);
    detachAndAbortRunController(session);
    releaseMemoryBuffers();
    deferredDocIds = [];
    clearCatalogState();
    catalogState = 'error';
    projects = [];
    projectSelect.replaceChildren();
    detachCloudAbortListener();
    cloudBinding = null;
    cloudStatusEl.textContent = reason;
    refreshCloudBtn.disabled = true;
    continueReadyBtn.disabled = true;
    setPhase('select');
    renderFilteredList();
    setStatus(reason);
  }

  function attachCloudAbortListener(binding) {
    detachCloudAbortListener();
    const sig = binding?.controllerSignal;
    if (!sig) return;
    const onAbort = () => handleCloudContextInvalidated();
    if (sig.aborted) {
      onAbort();
      return;
    }
    sig.addEventListener('abort', onAbort, { once: true });
    cloudAbortCleanup = () => sig.removeEventListener('abort', onAbort);
  }

  function assertActiveCloudBinding({ requireOnline = false, allowOfflineTransition = true } = {}) {
    if (activeSourceKind !== 'cloud') return;
    assertCloudBinding(resolveCloudSync(), cloudBinding, { requireOnline, allowOfflineTransition });
  }

  function updateSourceChrome() {
    const isCloud = activeSourceKind === 'cloud';
    noticeEl.textContent = isCloud ? CLOUD_NOTICE_TEXT : LOCAL_NOTICE_TEXT;
    projectLabelEl.textContent = isCloud ? 'Облачный проект' : 'Локальный проект';
    cloudBar.hidden = !isCloud;
    if (isCloud) {
      const sync = resolveCloudSync();
      if (cloudBinding && sync?.context === cloudBinding.ctx) {
        const modeText = sync.online ? 'онлайн' : 'офлайн (только проверенный кэш)';
        cloudStatusEl.textContent = `Google Drive · ${cloudBinding.accountName} · ${modeText}`;
        refreshCloudBtn.disabled = !sync.online;
      } else {
        cloudStatusEl.textContent = 'Нет активного аккаунта Google Drive.';
        refreshCloudBtn.disabled = true;
      }
    }
  }

  function releaseMemoryBuffers() {
    releaseAssembledParts(generatedParts);
    generatedParts = [];
    if (pendingPartial?.prep?.readyItems) {
      releasePreparedItems(pendingPartial.prep.readyItems);
    }
    pendingPartial = null;
  }

  function setStatus(text, progressDone = null, progressTotal = null) {
    statusEl.textContent = text;
    if (progressDone === null) {
      progressEl.hidden = true;
      progressEl.removeAttribute('value');
    } else {
      progressEl.hidden = false;
      progressEl.max = Math.max(1, progressTotal || 1);
      progressEl.value = progressDone;
    }
  }

  function setPhase(phase) {
    if (!session) return;
    session.phase = phase;
    const running = phase === 'preparing' || phase === 'finalizing' || phase === 'loading';
    selectSection.hidden = phase !== 'select' && phase !== 'loading';
    partialSection.hidden = phase !== 'partial-confirm';
    resultsSection.hidden = phase !== 'done';
    runBtn.hidden = phase !== 'select';
    newRunBtn.hidden = phase !== 'done';
    cancelBtn.textContent = running ? 'Отмена' : 'Закрыть';
    closeBtn.disabled = false;
    runBtn.disabled = running || !isCatalogReadyForCurrentProject() || selectedIds.size === 0;
    if (phase === 'select' || phase === 'loading') {
      updateCounterAndButtons();
    }
  }

  function updateCounterAndButtons() {
    const ready = isCatalogReadyForCurrentProject();
    const summary = ready
      ? summarizeSelection(projectDocs, selectedIds)
      : { documentCount: 0, slideCount: 0 };
    counterEl.textContent = `Выбрано: ${summary.documentCount} док. · ${summary.slideCount} холстов`;
    selectVisibleBtn.disabled = !ready || visibleItems.length === 0;
    selectAllProjectBtn.disabled = !ready || projectDocs.length === 0;
    clearSelectionBtn.disabled = !ready || selectedIds.size === 0;
    if (session?.phase === 'select') {
      runBtn.disabled = !ready || summary.documentCount === 0;
    }
    const unconfirmed = ready
      ? (lastRetryIds.length ? lastRetryIds : getUnconfirmedDocumentIds(history, projectSelect.value))
      : [];
    const availableUnconfirmed = unconfirmed.filter(id => projectDocs.some(d => d.documentId === id));
    retryUnconfirmedBtn.hidden = !ready || availableUnconfirmed.length === 0;
  }

  function renderFilteredList() {
    const mode = modeSelect.value;
    periodRow.hidden = mode !== FILTER_MODES.PERIOD;
    undatedWrap.hidden = mode !== FILTER_MODES.PERIOD;
    const isCustom = presetSelect.value === PERIOD_PRESETS.CUSTOM;
    fromWrap.hidden = !isCustom;
    toWrap.hidden = !isCustom;

    if (session?.phase === 'loading' || catalogState === 'loading') {
      visibleItems = [];
      listEl.replaceChildren(el('li', { className: 'fb-empty' }, 'Загрузка списка документов…'));
      updateCounterAndButtons();
      return;
    }

    if (!isCatalogReadyForCurrentProject()) {
      visibleItems = [];
      const emptyMsg = catalogState === 'cancelled'
        ? 'Загрузка списка документов отменена. Обновите каталог или выберите проект повторно.'
        : catalogState === 'error'
          ? 'Не удалось загрузить список документов проекта.'
          : (activeSourceKind === 'cloud'
            ? 'В выбранном облачном проекте нет доступных документов.'
            : 'В выбранном проекте нет сохранённых документов.');
      listEl.replaceChildren(el('li', { className: 'fb-empty' }, emptyMsg));
      updateCounterAndButtons();
      return;
    }

    const filtered = filterBatchDocuments(projectDocs, {
      mode,
      includeCards: includeCardsCheck.checked,
      includeTemplates: includeTemplatesCheck.checked,
      dateField: dateFieldSelect.value,
      preset: presetSelect.value,
      fromDate: fromDateInput.value,
      toDate: toDateInput.value,
      includeUndated: includeUndatedCheck.checked,
      search: searchInput.value,
    }, history);

    visibleItems = filtered.items;
    listEl.replaceChildren();

    if (!visibleItems.length) {
      const msg = projectDocs.length === 0
        ? (activeSourceKind === 'cloud'
          ? 'В выбранном облачном проекте нет доступных документов.'
          : 'В выбранном проекте нет сохранённых документов.')
        : 'По текущим фильтрам документы не найдены.';
      listEl.append(el('li', { className: 'fb-empty' }, msg));
      updateCounterAndButtons();
      return;
    }

    for (const doc of visibleItems) {
      const li = el('li', { className: 'fb-item', 'data-doc-id': doc.documentId });
      const label = el('label');
      const checkbox = el('input', { type: 'checkbox' });
      checkbox.checked = selectedIds.has(doc.documentId);
      checkbox.disabled = !doc.validStructure;
      checkbox.onchange = () => {
        if (checkbox.checked) selectedIds.add(doc.documentId);
        else selectedIds.delete(doc.documentId);
        updateCounterAndButtons();
      };

      const main = el('div', { className: 'fb-item-main' });
      main.append(el('div', { className: 'fb-item-title' }, doc.title));

      const metaRow = el('div', { className: 'fb-item-meta' });
      const typeLabel = doc.kind === 'card' ? 'Карточка' : doc.kind === 'template' ? 'Шаблон' : 'Неизвестный тип';
      const slidesLabel = doc.slideCount === null || doc.slideCount === undefined
        ? 'число холстов неизвестно'
        : doc.isSeries
          ? `Серия · ${doc.slideCount} холстов`
          : (doc.width > 0 && doc.height > 0 ? `1 холст · ${doc.width} × ${doc.height}` : '1 холст · размер неизвестен');
      metaRow.append(
        el('span', { className: 'fb-badge' }, `${typeLabel} · ${slidesLabel}`),
        el('span', {}, `Создан: ${formatDateRu(doc.createdAt)}`),
        el('span', {}, `Изменён: ${formatDateRu(doc.updatedAt)}`),
      );
      if (activeSourceKind === 'cloud') {
        if (doc.offlineUnavailable) {
          metaRow.append(el('span', { className: 'fb-badge fb-badge-err' }, 'Недоступен офлайн'));
        } else if (doc.isCachedLocally) {
          metaRow.append(el('span', { className: 'fb-badge fb-badge-ok' }, 'Кэш на устройстве'));
        } else {
          metaRow.append(el('span', { className: 'fb-badge' }, 'В облаке'));
        }
        if (doc.hasUnsavedLocalDraft) {
          metaRow.append(el('span', { className: 'fb-badge fb-badge-warn' }, 'Есть неотправленный локальный черновик'));
        }
        if (doc.metadataIncomplete) {
          const onlyTitleTruncated = Boolean(doc.titleTruncated) && !doc.metadataStructurallyIncomplete;
          const badgeText = onlyTitleTruncated
            ? 'Название уточнится при загрузке'
            : 'Неполные метаданные';
          metaRow.append(el('span', { className: 'fb-badge fb-badge-warn', title: doc.metadataHint || '' }, badgeText));
        }
      }
      const badge = describeArchiveBadge(doc.archiveState);
      metaRow.append(el('span', { className: badge.cls }, badge.text));
      if (!doc.validStructure) {
        metaRow.append(el('span', { className: 'fb-badge fb-badge-err' }, doc.invalidReason || 'Повреждённый снимок'));
      }
      main.append(metaRow);
      label.append(checkbox, main);
      li.append(label);
      listEl.append(li);
    }

    updateCounterAndButtons();
  }

  async function loadProjectDocuments(projectId, { refresh = false, sourceToken = null } = {}) {
    if (!session) return;
    if (sourceToken && !isUiContextCurrent(sourceToken, { checkProject: false })) return;
    const opSession = session;
    loadGeneration++;
    projectGeneration++;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortLoadController(opSession);
    detachAndAbortRunController(opSession);
    releaseMemoryBuffers();
    deferredDocIds = [];
    clearCatalogState();
    if (!projectId) {
      catalogState = 'idle';
      setPhase('select');
      renderFilteredList();
      return;
    }

    const loadController = new AbortController();
    const onParentAbort = () => loadController.abort();
    opSession.controller.signal.addEventListener('abort', onParentAbort, { once: true });
    opSession.loadController = loadController;
    catalogState = 'loading';
    const loadToken = captureUiContext({ projectId, loadGen: loadGeneration });

    setPhase('loading');
    setStatus(loadToken.sourceKind === 'cloud'
      ? (refresh ? 'Обновляем каталог облачного проекта…' : 'Читаем облачный каталог проекта…')
      : 'Читаем сохранённые документы проекта…');
    renderFilteredList();
    try {
      const docs = await loadToken.source.listDocuments(projectId, { signal: loadController.signal, refresh });
      if (!isUiContextCurrent(loadToken, { checkProject: true }) || loadGeneration !== loadToken.loadGeneration || loadController.signal.aborted) return;
      assertActiveCloudBinding({ allowOfflineTransition: true });
      projectDocs = docs;
      loadedProjectId = projectId;
      catalogState = 'ready';
      history = loadBatchHistory(undefined, loadToken.historyKey);
      setPhase('select');
      renderFilteredList();
      if (modeSelect.value === FILTER_MODES.NEW_AND_CHANGED) {
        for (const doc of visibleItems) {
          if (doc.validStructure) selectedIds.add(doc.documentId);
        }
        renderFilteredList();
      }
      setStatus(loadToken.sourceKind === 'cloud'
        ? `Загружено облачных документов: ${projectDocs.length}.`
        : `Загружено сохранённых документов: ${projectDocs.length}.`);
    } catch (error) {
      if (!isUiContextCurrent(loadToken, { checkProject: true }) || loadGeneration !== loadToken.loadGeneration || loadController.signal.aborted) return;
      if (error?.code === 'source.account-changed' || error?.code === 'source.session-changed') {
        handleCloudContextInvalidated(error.message);
        return;
      }
      clearCatalogState();
      catalogState = 'error';
      setPhase('select');
      renderFilteredList();
      setStatus(error?.message || 'Не удалось прочитать документы проекта.');
    } finally {
      opSession.controller.signal.removeEventListener('abort', onParentAbort);
      if (session === opSession && session.loadController === loadController) session.loadController = null;
    }
  }

  async function finalizeParts(opToken, project, readyItems, failedSkippedCount = 0, deferredItems = [], memoryBudgetBytes = resolveBatchMemoryBudget()) {
    if (!isActiveRun(opToken)) {
      releasePreparedItems(readyItems);
      return;
    }
    let assembledParts = null;
    let committed = false;
    setPhase('finalizing');
    try {
      if (opToken.sourceKind === 'cloud') {
        assertCloudBinding(resolveCloudSync(), opToken.binding, { signal: opToken.runController.signal, allowOfflineTransition: false });
        if (typeof opToken.source?.verifyDocumentsUnchanged === 'function' && readyItems.length > 0) {
          setStatus('Проверяем актуальность облачных ревизий…');
          await opToken.source.verifyDocumentsUnchanged(
            project.id,
            readyItems.map(item => ({
              documentId: item.documentId,
              cloudRevisionId: item.sourceRevisionId,
              sourceSha256: item.sourceSha256,
              epoch: item.sourceEpoch ?? '',
            })),
            { signal: opToken.runController.signal },
          );
          if (!isActiveRun(opToken)) {
            releasePreparedItems(readyItems);
            return;
          }
        }
        assertCloudBinding(resolveCloudSync(), opToken.binding, { signal: opToken.runController.signal, allowOfflineTransition: false });
      }
      const timeZone = detectUserTimeZone();
      const { parts } = assembleBatchParts({
        project,
        preparedReadyItems: readyItems,
        groupingMode: groupingSelect.value,
        timeZone,
        releaseInputs: true,
      });
      assembledParts = parts;
      if (!isActiveRun(opToken)) {
        releaseAssembledParts(assembledParts);
        assembledParts = null;
        return;
      }
      if (opToken.sourceKind === 'cloud') {
        assertCloudBinding(resolveCloudSync(), opToken.binding, { signal: opToken.runController.signal, allowOfflineTransition: false });
      }
      generatedParts = assembledParts;
      committed = true;
      deferredDocIds = deferredItems.map(d => d.documentId);

      let nextHistory = loadBatchHistory(undefined, opToken.historyKey);
      for (const part of assembledParts) {
        nextHistory = recordBuiltJob(nextHistory, {
          jobId: part.jobId,
          projectId: project.id,
          ...(opToken.sourceKind === 'cloud' ? { archiveProjectId: part.archiveProjectId, sourceKind: 'cloud' } : { sourceKind: 'local' }),
          projectName: project.name,
          createdAt: part.manifest.createdAt,
          groupingMode: groupingSelect.value,
          partIndex: part.partIndex,
          partCount: part.partCount,
          fileName: part.fileName,
          documents: part.sourceDocs.map((doc, idx) => ({
            docIndex: idx,
            documentId: doc.documentId,
            title: doc.title,
            kind: doc.kind,
            isSeries: doc.isSeries,
            slideCount: doc.slideCount,
            revisionId: doc.revisionId,
            contentFingerprint: doc.contentFingerprint,
            ...(doc.sourceRevisionId ? { sourceRevisionId: doc.sourceRevisionId } : {}),
            ...(doc.sourceSha256 ? { sourceSha256: doc.sourceSha256 } : {}),
            ...(doc.sourceEpoch !== undefined ? { sourceEpoch: doc.sourceEpoch } : {}),
            updatedAt: doc.updatedAt,
            partIndex: part.partIndex,
            diagnosticsSummary: (doc.diagnostics || []).map(d => d.code).slice(0, 3).join(', '),
          })),
        });
      }
      history = saveBatchHistory(nextHistory, undefined, opToken.historyKey);

      partsListEl.replaceChildren();
      const warningEntries = [];
      for (const part of assembledParts) {
        const li = el('li', { className: 'fb-part-row' });
        const info = el('div', { className: 'fb-part-info' });
        info.append(
          el('strong', {}, part.fileName),
          el('div', { className: 'fb-item-meta' },
            `Часть ${part.partIndex} из ${part.partCount} · ${part.documentCount} док. · ${part.slideCount} холстов · ${formatSize(part.bytes.byteLength)} · jobId: ${part.jobId}`),
        );
        const dlBtn = el('button', { type: 'button', className: 'btn btn-primary' }, 'Скачать .kartobatch');
        dlBtn.onclick = () => {
          if (!part.bytes || !isUiContextCurrent(opToken, { checkProject: true }) || opToken.runGeneration !== runGeneration) return;
          if (opToken.sourceKind === 'cloud') {
            try {
              assertCloudBinding(resolveCloudSync(), opToken.binding, { allowOfflineTransition: true });
            } catch (err) {
              handleCloudContextInvalidated(err.message);
              return;
            }
          }
          download(new Blob([part.bytes], { type: 'application/zip' }), part.fileName);
          part.bytes = null;
          const latestHistory = loadBatchHistory(undefined, opToken.historyKey);
          history = saveBatchHistory(markJobDownloaded(latestHistory, part.jobId), undefined, opToken.historyKey);
          dlBtn.disabled = true;
          dlBtn.textContent = 'Скачано (память освобождена)';
          updateCounterAndButtons();
        };
        li.append(info, dlBtn);
        partsListEl.append(li);

        for (const doc of part.sourceDocs) {
          for (const d of doc.diagnostics || []) {
            if (exchangeDiagnosticLevel(d) !== 'info' || d.severity === 'warning') {
              warningEntries.push(`«${doc.title}»: ${describeDiagnosticItem(d)}`);
            }
          }
        }
      }

      if (deferredDocIds.length > 0) {
        deferredBox.hidden = false;
        deferredText.textContent = `Достигнут лимит памяти одной операции (${formatSize(memoryBudgetBytes)}). Отложено документов: ${deferredDocIds.length}. Скачайте готовые части и продолжите следующую группу.`;
        continueDeferredBtn.textContent = `Продолжить оставшиеся (${deferredDocIds.length})`;
      } else {
        deferredBox.hidden = true;
      }

      warningsList.replaceChildren();
      warningsDetails.hidden = warningEntries.length === 0;
      warningsSummary.textContent = `Предупреждения совместимости (${warningEntries.length})`;
      for (const text of warningEntries) {
        warningsList.append(el('li', {}, text));
      }

      const totalDocs = assembledParts.reduce((sum, p) => sum + p.documentCount, 0);
      const totalSlides = assembledParts.reduce((sum, p) => sum + p.slideCount, 0);
      const skippedText = failedSkippedCount > 0 ? ` Исключено с ошибками: ${failedSkippedCount}.` : '';
      const deferredSummaryText = deferredDocIds.length > 0 ? ` Отложено в следующую группу: ${deferredDocIds.length}.` : '';
      resultsSummaryEl.textContent = `Сформировано архивов: ${assembledParts.length} · Документов: ${totalDocs} · Холстов: ${totalSlides}.${skippedText}${deferredSummaryText}`;
      setPhase('done');
      setStatus(failedSkippedCount > 0
        ? `Сформировано с исключениями: ${totalDocs} док. в ${assembledParts.length} архив(ах).`
        : deferredDocIds.length > 0
          ? `Готова группа: ${totalDocs} док. Осталось: ${deferredDocIds.length}.`
          : `Готово: ${assembledParts.length} архив(ов) .kartobatch.`);
    } catch (error) {
      // Release ONLY this operation's own buffers before checking ownership.
      releasePreparedItems(readyItems);
      if (assembledParts && !committed) {
        releaseAssembledParts(assembledParts);
        assembledParts = null;
      }
      if (!isActiveRun(opToken)) return;
      if (error?.code === 'source.account-changed' || error?.code === 'source.session-changed') {
        handleCloudContextInvalidated(error.message);
        return;
      }
      if (opToken.runController.signal.aborted || error?.code === 'operation.cancelled') {
        setPhase('select');
        setStatus('Сборка пакетного экспорта отменена. Архив не сформирован.');
        return;
      }
      releaseMemoryBuffers();
      setPhase('select');
      setStatus(error?.detail || error?.message || 'Не удалось собрать архив .kartobatch.');
    }
  }

  async function startBatchExport() {
    if (!session || session.phase !== 'select' || !isCatalogReadyForCurrentProject()) return;
    const project = projects.find(p => p.id === projectSelect.value);
    if (!project) {
      setStatus('Выберите проект.');
      return;
    }
    const selectedDocs = projectDocs.filter(doc => selectedIds.has(doc.documentId));
    if (!selectedDocs.length) {
      setStatus('Выберите хотя бы один документ.');
      return;
    }
    if (activeSourceKind === 'cloud') {
      try {
        assertActiveCloudBinding({ allowOfflineTransition: false });
      } catch (err) {
        handleCloudContextInvalidated(err.message);
        return;
      }
    }

    const opSession = session;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortRunController(opSession);
    const runController = new AbortController();
    const onParentAbort = () => runController.abort();
    opSession.controller.signal.addEventListener('abort', onParentAbort, { once: true });
    opSession.runController = runController;
    const runToken = captureUiContext({ projectId: project.id, runGen: runGeneration, runController });

    setPhase('preparing');
    releaseMemoryBuffers();
    deferredDocIds = [];
    setStatus(`Подготавливаем документы: 0 из ${selectedDocs.length}…`, 0, selectedDocs.length);

    try {
      const prep = await prepareBatchDocuments({
        source: runToken.source,
        project,
        selectedDocs,
        createExport,
        timeZone: detectUserTimeZone(),
        signal: runController.signal,
        assertSession: runToken.sourceKind === 'cloud'
          ? () => assertCloudBinding(resolveCloudSync(), runToken.binding, { signal: runController.signal, allowOfflineTransition: false })
          : undefined,
        memoryBudgetBytes: resolveBatchMemoryBudget(),
        onProgress({ index, total, title }) {
          if (!isActiveRun(runToken)) return;
          if (index < total) {
            setStatus(`Подготавливаем ${index + 1} / ${total}: ${title}…`, index, total);
          } else {
            setStatus('Собираем пакет .kartobatch…', total, total);
          }
        },
      });

      if (!isActiveRun(runToken)) {
        releasePreparedItems(prep.readyItems);
        return;
      }
      if (prep.abortedBySessionChange) {
        releasePreparedItems(prep.readyItems);
        handleCloudContextInvalidated(prep.abortReason || 'Облачный аккаунт или сеанс изменился. Операция остановлена.');
        return;
      }
      if (prep.cancelled || runController.signal.aborted) {
        releasePreparedItems(prep.readyItems);
        setPhase('select');
        setStatus('Подготовка пакетного экспорта отменена. Архив не сформирован.');
        return;
      }

      if (prep.failedItems.length > 0) {
        pendingPartial = { project, prep, token: runToken };
        partialListEl.replaceChildren();
        for (const item of prep.failedItems) {
          const reason = item.status === DOC_PREP_STATUS.OVERSIZED
            ? item.message
            : (item.diagnostics?.map(describeDiagnosticItem).join('; ') || item.message);
          partialListEl.append(el('li', {}, `«${item.title}» (${item.slideCount ?? '?'} холст.): ${reason}`));
        }
        partialSummaryEl.textContent = prep.readyItems.length > 0
          ? `Ошибок: ${prep.failedItems.length}. Готовы к включению: ${prep.readyItems.length}. Невыгруженные документы не попадут в архив.`
          : `Ни один из выбранных документов (${prep.failedItems.length}) не удалось подготовить для Figma.`;
        continueReadyBtn.hidden = prep.readyItems.length === 0;
        continueReadyBtn.disabled = false;
        continueReadyBtn.textContent = `Собрать без ошибочных (${prep.readyItems.length})`;
        setPhase('partial-confirm');
        setStatus(`Есть ошибки в ${prep.failedItems.length} документ(ах). Подтвердите продолжение или вернитесь к выбору.`);
        return;
      }

      await finalizeParts(runToken, project, prep.readyItems, 0, prep.deferredItems, prep.memoryBudgetBytes);
    } catch (error) {
      if (!isActiveRun(runToken)) return;
      if (error?.code === 'source.account-changed' || error?.code === 'source.session-changed') {
        handleCloudContextInvalidated(error.message);
        return;
      }
      releaseMemoryBuffers();
      setPhase('select');
      setStatus(error?.detail || error?.message || 'Не удалось подготовить документы для пакета.');
    } finally {
      opSession.controller.signal.removeEventListener('abort', onParentAbort);
      if (session === opSession && session.runController === runController) session.runController = null;
    }
  }

  async function handleReportFile(file) {
    if (!file || !session || session.phase !== 'select' || !isCatalogReadyForCurrentProject()) return;
    const token = captureUiContext({ runGen: runGeneration });
    const opGen = ++reportOpGeneration;
    const isCurrent = () => Boolean(
      session &&
      session.phase === 'select' &&
      isCatalogReadyForCurrentProject() &&
      isUiContextCurrent(token, { checkProject: true }) &&
      token.runGeneration === runGeneration &&
      reportOpGeneration === opGen,
    );
    try {
      const text = await file.text();
      if (!isCurrent()) return;
      if (token.sourceKind === 'cloud') {
        assertCloudBinding(resolveCloudSync(), token.binding, { allowOfflineTransition: true });
      }
      const currentHistory = loadBatchHistory(undefined, token.historyKey);
      const validationOpts = token.sourceKind === 'cloud' && token.binding
        ? { expectedSourceKind: 'cloud', expectedProjectPrefix: 'cloud:' + token.binding.scopeDigest + ':' }
        : { expectedSourceKind: 'local' };
      const validated = parseAndValidateFigmaReport(text, currentHistory, validationOpts);
      const applied = applyFigmaBatchReport(currentHistory, validated);
      if (!isCurrent()) return;
      if (token.sourceKind === 'cloud') {
        assertCloudBinding(resolveCloudSync(), token.binding, { allowOfflineTransition: true });
      }
      history = saveBatchHistory(applied.history, undefined, token.historyKey);
      lastRetryIds = applied.retryDocumentIds;
      const skippedExistingPart = applied.summary.skippedExisting > 0
        ? `, пропущено без обновления новой ревизии ${applied.summary.skippedExisting}`
        : '';
      const msg = applied.alreadyApplied
        ? `Отчёт уже был применён (${applied.jobId}): подтверждено ${applied.summary.imported + applied.summary.skipped}${skippedExistingPart}, ошибок ${applied.summary.failed}.`
        : `Отчёт ${applied.jobId} применён: импортировано ${applied.summary.imported}, подтверждено дубликатов ${applied.summary.skipped}${skippedExistingPart}, ошибок ${applied.summary.failed}, неизвестно ${applied.summary.unknown}.`;
      reportStatusEl.textContent = msg;
      setStatus(msg);
      renderFilteredList();
    } catch (error) {
      if (!isCurrent()) return;
      if (error?.code === 'source.account-changed' || error?.code === 'source.session-changed') {
        handleCloudContextInvalidated(error.message);
        return;
      }
      const msg = error?.message || 'Не удалось проверить отчёт плагина Figma.';
      reportStatusEl.textContent = msg;
      setStatus(msg);
    }
  }

  async function activateSource(kind, { preferredProjectId, refresh = false } = {}) {
    if (!session) return;
    const opSession = session;
    sourceGeneration++;
    projectGeneration++;
    loadGeneration++;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortLoadController(opSession);
    detachAndAbortRunController(opSession);
    releaseMemoryBuffers();
    detachCloudAbortListener();
    deferredDocIds = [];
    clearCatalogState();
    catalogState = 'loading';
    projects = [];
    projectSelect.replaceChildren();
    reportStatusEl.textContent = '';

    activeSourceKind = kind === 'cloud' ? 'cloud' : 'local';
    sourceSelect.value = activeSourceKind;

    if (activeSourceKind === 'cloud') {
      const sync = resolveCloudSync();
      cloudBinding = captureCloudBinding(sync);
      if (!cloudBinding) {
        activeSource = localSource;
        activeHistoryKey = BATCH_HISTORY_STORAGE_KEY;
        catalogState = 'idle';
        updateSourceChrome();
        setPhase('select');
        renderFilteredList();
        setStatus('Нет активного облачного аккаунта Google Drive.');
        return;
      }
      activeSource = createCloudBatchSource({
        getCloudSync: resolveCloudSync,
        getLocalFonts: getFonts,
        binding: cloudBinding,
      });
      activeHistoryKey = cloudBinding.historyStorageKey;
      attachCloudAbortListener(cloudBinding);
    } else {
      cloudBinding = null;
      activeSource = localSource;
      activeHistoryKey = BATCH_HISTORY_STORAGE_KEY;
    }

    history = loadBatchHistory(undefined, activeHistoryKey);
    updateSourceChrome();

    const sourceToken = captureUiContext({ projectId: '', loadGen: loadGeneration });
    const loadController = new AbortController();
    const onParentAbort = () => loadController.abort();
    opSession.controller.signal.addEventListener('abort', onParentAbort, { once: true });
    opSession.loadController = loadController;
    setPhase('loading');
    renderFilteredList();
    setStatus(sourceToken.sourceKind === 'cloud'
      ? (refresh ? 'Обновляем список облачных проектов…' : 'Загружаем список облачных проектов…')
      : 'Загружаем список проектов…');

    let loadedProjects = [];
    let listFailed = false;
    try {
      loadedProjects = await sourceToken.source.listProjects({ signal: loadController.signal, refresh });
    } catch (error) {
      if (!isUiContextCurrent(sourceToken, { checkProject: false }) || loadGeneration !== sourceToken.loadGeneration) return;
      if (loadController.signal.aborted) {
        catalogState = 'cancelled';
        setPhase('select');
        renderFilteredList();
        setStatus('Загрузка списка отменена.');
        return;
      }
      if (error?.code === 'source.account-changed' || error?.code === 'source.session-changed') {
        handleCloudContextInvalidated(error.message);
        return;
      }
      listFailed = true;
      setStatus(error?.message || 'Не удалось получить список проектов.');
    } finally {
      opSession.controller.signal.removeEventListener('abort', onParentAbort);
      if (session === opSession && session.loadController === loadController) session.loadController = null;
    }
    if (!isUiContextCurrent(sourceToken, { checkProject: false }) || loadGeneration !== sourceToken.loadGeneration) return;
    if (loadController.signal.aborted) {
      catalogState = 'cancelled';
      setPhase('select');
      renderFilteredList();
      setStatus('Загрузка списка отменена.');
      return;
    }
    if (listFailed) {
      projects = [];
      catalogState = 'error';
      setPhase('select');
      renderFilteredList();
      return;
    }

    projects = loadedProjects;
    projectSelect.replaceChildren();
    for (const p of projects) {
      projectSelect.append(el('option', { value: p.id }, p.name));
    }
    const homeSelectProject = sourceToken.sourceKind === 'local'
      ? document.getElementById('homeExportProject')?.value
      : '';
    const defaultId = preferredProjectId || homeSelectProject || getProjectId?.() || projects[0]?.id || '';
    if (defaultId && projects.some(p => p.id === defaultId)) {
      projectSelect.value = defaultId;
    }

    if (projectSelect.value) {
      await loadProjectDocuments(projectSelect.value, { refresh, sourceToken });
    } else {
      clearCatalogState();
      catalogState = 'idle';
      setPhase('select');
      renderFilteredList();
      setStatus(sourceToken.sourceKind === 'cloud'
        ? 'Нет доступных облачных проектов для активного аккаунта.'
        : 'Нет доступных локальных проектов.');
    }
  }

  function dismiss() {
    if (!session) return;
    const closingSession = session;
    dialogGeneration++;
    sourceGeneration++;
    projectGeneration++;
    loadGeneration++;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortLoadController(closingSession);
    detachAndAbortRunController(closingSession);
    closingSession.controller.abort();
    session = null;
    detachCloudAbortListener();
    cloudBinding = null;
    releaseMemoryBuffers();
    deferredDocIds = [];
    clearCatalogState();
    catalogState = 'idle';
    onActiveChange(false);
    if (dialog.open) dialog.close();
  }

  async function open(preferredProjectId) {
    if (isSingleOpActive()) {
      report?.('Завершите или отмените текущую операцию с Figma');
      return;
    }
    if (session) {
      report?.('Операция пакетного экспорта в Figma уже открыта');
      return;
    }
    dialogGeneration++;
    sourceGeneration++;
    projectGeneration++;
    loadGeneration++;
    runGeneration++;
    reportOpGeneration++;
    session = { controller: new AbortController(), loadController: null, runController: null, phase: 'loading' };
    onActiveChange(true);
    releaseMemoryBuffers();
    deferredDocIds = [];
    clearCatalogState();
    catalogState = 'idle';
    reportStatusEl.textContent = '';

    const hasCloudContext = Boolean(captureCloudBinding(resolveCloudSync()));
    sourceWrap.hidden = !hasCloudContext;
    const initialSourceKind = hasCloudContext && sourceSelect.value === 'cloud' ? 'cloud' : 'local';

    dialog.showModal();
    await activateSource(initialSourceKind, { preferredProjectId });
  }

  sourceSelect.onchange = () => {
    if (session) void activateSource(sourceSelect.value);
  };
  refreshCloudBtn.onclick = () => {
    if (!session || activeSourceKind !== 'cloud') return;
    if (projectSelect.value) {
      void loadProjectDocuments(projectSelect.value, { refresh: true });
    } else {
      void activateSource('cloud', { refresh: true });
    }
  };
  projectSelect.onchange = () => {
    loadGeneration++;
    projectGeneration++;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortLoadController(session);
    detachAndAbortRunController(session);
    releaseMemoryBuffers();
    deferredDocIds = [];
    clearCatalogState();
    if (session) void loadProjectDocuments(projectSelect.value);
  };
  for (const ctrl of [modeSelect, dateFieldSelect, presetSelect, fromDateInput, toDateInput, includeCardsCheck, includeTemplatesCheck, includeUndatedCheck]) {
    ctrl.onchange = () => renderFilteredList();
  }
  searchInput.oninput = () => renderFilteredList();

  selectVisibleBtn.onclick = () => {
    if (!isCatalogReadyForCurrentProject()) return;
    for (const doc of visibleItems) {
      if (doc.validStructure) selectedIds.add(doc.documentId);
    }
    renderFilteredList();
  };
  selectAllProjectBtn.onclick = () => {
    if (!isCatalogReadyForCurrentProject()) return;
    for (const doc of projectDocs) {
      if (doc.validStructure) selectedIds.add(doc.documentId);
    }
    renderFilteredList();
  };
  clearSelectionBtn.onclick = () => {
    if (!isCatalogReadyForCurrentProject()) return;
    selectedIds.clear();
    renderFilteredList();
  };

  uploadReportBtn.onclick = () => {
    if (!isCatalogReadyForCurrentProject()) return;
    reportInput.value = '';
    reportInput.click();
  };
  reportInput.onchange = () => {
    const file = reportInput.files?.[0];
    reportInput.value = '';
    if (file) void handleReportFile(file);
  };
  retryUnconfirmedBtn.onclick = () => {
    if (!isCatalogReadyForCurrentProject()) return;
    const unconfirmed = lastRetryIds.length
      ? lastRetryIds
      : getUnconfirmedDocumentIds(history, projectSelect.value);
    selectedIds = new Set(unconfirmed.filter(id => projectDocs.some(d => d.documentId === id && d.validStructure)));
    modeSelect.value = FILTER_MODES.MANUAL;
    includeCardsCheck.checked = true;
    includeTemplatesCheck.checked = true;
    renderFilteredList();
    setStatus(`Выбраны неподтверждённые документы (${selectedIds.size}).`);
  };

  runBtn.onclick = () => void startBatchExport();
  backToSelectBtn.onclick = () => {
    if (!session) return;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortRunController(session);
    releaseMemoryBuffers();
    setPhase('select');
    setStatus('Измените набор документов или исправьте ошибки перед повторной сборкой.');
  };
  continueReadyBtn.onclick = () => {
    if (!session || session.phase !== 'partial-confirm' || !pendingPartial) return;
    const { project, prep, token } = pendingPartial;
    pendingPartial = null;
    if (!isUiContextCurrent(token, { checkProject: true }) || token.runGeneration !== runGeneration) {
      releasePreparedItems(prep.readyItems);
      return;
    }
    const opSession = session;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortRunController(opSession);
    const finalizeController = new AbortController();
    const onParentAbort = () => finalizeController.abort();
    opSession.controller.signal.addEventListener('abort', onParentAbort, { once: true });
    opSession.runController = finalizeController;
    const finalizeToken = captureUiContext({
      projectId: project.id,
      runGen: runGeneration,
      runController: finalizeController,
    });
    void (async () => {
      try {
        await finalizeParts(
          finalizeToken,
          project,
          prep.readyItems,
          prep.failedItems.length,
          prep.deferredItems,
          prep.memoryBudgetBytes,
        );
      } finally {
        opSession.controller.signal.removeEventListener('abort', onParentAbort);
        if (session === opSession && session.runController === finalizeController) session.runController = null;
      }
    })();
  };
  continueDeferredBtn.onclick = () => {
    if (!session) return;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortRunController(session);
    const nextIds = [...deferredDocIds];
    releaseMemoryBuffers();
    deferredDocIds = [];
    selectedIds = new Set(nextIds.filter(id => projectDocs.some(d => d.documentId === id && d.validStructure)));
    modeSelect.value = FILTER_MODES.MANUAL;
    includeCardsCheck.checked = true;
    includeTemplatesCheck.checked = true;
    setPhase('select');
    renderFilteredList();
    setStatus(`Выбрана следующая группа документов (${selectedIds.size}). Нажмите «Сформировать пакет».`);
  };
  newRunBtn.onclick = () => {
    if (!session) return;
    runGeneration++;
    reportOpGeneration++;
    detachAndAbortRunController(session);
    releaseMemoryBuffers();
    deferredDocIds = [];
    setPhase('select');
    renderFilteredList();
  };

  closeBtn.onclick = dismiss;
  cancelBtn.onclick = () => {
    if (session?.phase === 'preparing') {
      cancelActiveRun('Подготовка пакетного экспорта отменена. Архив не сформирован.');
      return;
    }
    if (session?.phase === 'finalizing') {
      cancelActiveRun('Сборка пакетного экспорта отменена. Архив не сформирован.');
      return;
    }
    if (session?.phase === 'loading') {
      cancelLoading();
      return;
    }
    dismiss();
  };
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (session?.phase === 'preparing') {
      cancelActiveRun('Подготовка пакетного экспорта отменена. Архив не сформирован.');
      return;
    }
    if (session?.phase === 'finalizing') {
      cancelActiveRun('Сборка пакетного экспорта отменена. Архив не сформирован.');
      return;
    }
    if (session?.phase === 'loading') {
      cancelLoading();
      return;
    }
    dismiss();
  });
  window.addEventListener('pagehide', dismiss);

  const triggerBtn = document.getElementById(BUTTON_ID);
  if (triggerBtn) {
    triggerBtn.onclick = () => void open();
  }

  return {
    open,
    isBusy: isOpen,
  };
}
