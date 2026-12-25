import { remainingDayGroupSizes } from './batch-calendar-layout.ts';
import {
  computeDateRange,
  resolveCalendarBucket,
  resolveCalendarHierarchy,
  type BatchLayoutMode,
} from './batch-calendar.ts';
import {
  BATCH_LIMITS,
  BatchError,
  inspectBatchArchive,
  validateBatchPackages,
  type InspectedBatch,
} from './batch-container.ts';
import type { ReimportPolicy } from './batch-metadata.ts';
import { asDiagnostic, type Diagnostic } from './model.ts';
import { CHUNK, nextChunk, sha256Hex, type CommandBody, type Event, type EventBody, type Fault } from './protocol.ts';

export type BatchUiBridge = {
  isConnected: () => boolean;
  isSingleOpActive: () => boolean;
  setBatchActive: (active: boolean) => void;
  newRequestId: () => number;
  sendMessage: (reqId: number, seq: number, body: CommandBody) => void;
  setStatus: (text: string, error?: boolean) => void;
  setProgress: (value: number | null, max?: number) => void;
  getFault: () => Fault;
};

type BatchPreviewEvent = Extract<Event, { kind: 'batch-preview' }>;
type BatchSummaryEvent = Extract<EventBody, { kind: 'batch-summary' }>;

type PendingWaiter = {
  resolve: (evt: Event) => void;
  reject: (err: Error) => void;
};

const batchExplanations: Record<string, string> = {
  'batch.archive-size': 'Архив превышает максимальный размер 128 МиБ или пуст.',
  'batch.format': 'Неверный формат пакетного файла. Требуется kartochnaya-figma-batch-v1.',
  'batch.version-unsupported': 'Версия пакетного контейнера не поддерживается этой версией плагина.',
  'batch.capability-unsupported': 'Пакет требует неподдерживаемых возможностей.',
  'batch.crc': 'Контрольная сумма ZIP пакета повреждена.',
  'batch.sha256': 'Контрольная сумма SHA-256 вложенного пакета .kartofx не совпала.',
  'batch.nested-kartofx-invalid': 'Один из вложенных пакетов .kartofx повреждён или не прошёл проверку.',
  'batch.fingerprint-mismatch': 'Отпечаток содержимого не соответствует манифесту.',
  'batch.project-mismatch': 'Открытый Figma-файл уже привязан к другому проекту КАРТОЧНОЙ.',
  'batch.project-unbound': 'Подтвердите привязку нового Figma-файла к проекту.',
  'batch.binding-corrupt': 'Служебная привязка проекта в этом файле повреждена.',
  'batch.font-missing': 'В Figma отсутствуют требуемые шрифты документа.',
  'batch.warnings-unconfirmed': 'Импорт требует подтверждения предупреждений совместимости.',
  'batch.partial-series-restored': 'Восстановлены только недостающие холсты серии.',
  'batch.partial-series-complement': 'Недостающие слайды серии размещены отдельным дополнением, чтобы не нарушать порядок или сторонние контейнеры.',
  'batch.partial-recovery-ambiguous': 'Восстановление серии пропущено во избежание дубликатов.',
  'batch.canvas-no-space': 'На текущей странице недостаточно безопасного места. Выберите другую страницу или файл вручную либо уменьшите пакет.',
  'batch.index-incomplete': 'Поиск дубликатов по файлу не завершён (часть страниц не загружена или достигнут лимит). Календарный импорт остановлен для защиты от дубликатов.',
  'batch.identity-ambiguous': 'Обнаружены повреждённые метаданные управляемых узлов. Импорт остановлен, чтобы не создать дубликаты.',
  'batch.calendar-missing': 'В команде документа отсутствуют календарные данные.',
  'batch.calendar-continuation': 'Создана секция продолжения, чтобы не затронуть соседние объекты.',
  'batch.calendar-out-of-order-placement': 'Более ранний период размещён как дополнение без перемещения существующих секций.',
  'batch.calendar-chronology-fallback': 'Колонка месяца размещена в ближайшей безопасной свободной области холста.',
  'batch.index-partial': 'Часть страниц не была проверена при поиске дубликатов.',
  'operation.context': 'Страница Figma изменилась во время операции.',
  'operation.cancelled': 'Пакетный импорт отменён.',
};

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function initBatchUi(bridge: BatchUiBridge) {
  const fileInput = el<HTMLInputElement>('batch-file');
  const pickedName = el('batch-picked-name');
  const picker = el('batch-picker');
  const previewBox = el('batch-preview-box');
  const projectInfo = el('batch-project-info');
  const statsInfo = el('batch-stats-info');
  const planInfo = el('batch-plan-info');
  const bindingWarning = el('batch-binding-warning');
  const bindRow = el('batch-bind-row');
  const bindConfirm = el<HTMLInputElement>('batch-bind-confirm');
  const groupingSelect = el<HTMLSelectElement>('batch-grouping');
  const policySelect = el<HTMLSelectElement>('batch-policy');
  const stopOnErrorCheck = el<HTMLInputElement>('batch-stop-on-error');
  const acceptWarningsCheck = el<HTMLInputElement>('batch-accept-warnings');
  const docList = el('batch-doc-list');
  const runBtn = el<HTMLButtonElement>('batch-run');
  const cancelBtn = el<HTMLButtonElement>('batch-cancel-btn');
  const summaryBox = el('batch-summary-box');
  const summaryText = el('batch-summary-text');
  const reportText = el<HTMLTextAreaElement>('batch-report-text');
  const copyReportBtn = el<HTMLButtonElement>('batch-copy-report');
  const downloadReportBtn = el<HTMLButtonElement>('batch-download-report');
  const reportStatus = el('batch-report-status');

  let loaded: InspectedBatch | undefined;
  let lastPreview: BatchPreviewEvent | undefined;
  let running = false;
  let reading = false;
  let cancelRequested = false;
  let activeReqId = 0;
  let outSeq = 0;
  let expectedInSeq = 0;
  let waiter: PendingWaiter | undefined;
  let lastReportJson = '';
  let lastReportFileName = 'kartochnaya-batch-report.json';
  let summarySource: 'none' | 'run' | 'preview-skipped' = 'none';

  const send = (body: CommandBody) => {
    bridge.sendMessage(activeReqId, outSeq++, body);
  };

  const waitEvent = (): Promise<Event> =>
    new Promise((resolve, reject) => {
      waiter = { resolve, reject };
    });

  const renderControls = () => {
    const connected = bridge.isConnected();
    const singleBusy = bridge.isSingleOpActive();
    fileInput.disabled = !connected || running || reading || singleBusy;
    groupingSelect.disabled = running || reading || !loaded;
    policySelect.disabled = running || reading || !loaded;
    stopOnErrorCheck.disabled = running || reading || !loaded;
    acceptWarningsCheck.disabled = running || reading || !loaded;
    bindConfirm.disabled = running || reading;

    const mode = groupingSelect.value as BatchLayoutMode;
    const indexBlocked = Boolean(
      mode === 'calendar' &&
        lastPreview &&
        (lastPreview.indexScope === 'partial' || (lastPreview.indexDetail?.corruptMetaNodes ?? 0) > 0),
    );
    const bindingOk = Boolean(
      lastPreview &&
        (lastPreview.binding.status === 'matched' ||
          (lastPreview.binding.status === 'unbound' && bindConfirm.checked)),
    );
    const hasWork = Boolean(lastPreview && lastPreview.items.some(item => item.action === 'import'));

    runBtn.disabled = !connected || running || reading || singleBusy || !loaded || !lastPreview || !bindingOk || !hasWork || indexBlocked;
    cancelBtn.hidden = !running && !reading;
    cancelBtn.disabled = (!running && !reading) || cancelRequested;
  };

  const explainError = (code: string, detail?: string) => {
    const base = batchExplanations[code] ?? 'Операция с пакетом завершилась ошибкой.';
    return detail ? `${base} (${detail})` : base;
  };

  const renderPreview = () => {
    if (!loaded || !lastPreview) {
      previewBox.hidden = true;
      renderControls();
      return;
    }

    const { manifest } = loaded;
    const mode = groupingSelect.value as BatchLayoutMode;
    const totalSlides = manifest.documents.reduce((acc, d) => acc + d.slideCount, 0);
    const range = computeDateRange(manifest.documents, manifest.grouping.utcOffsetMinutes);
    const rangeText = range.minDate && range.maxDate
      ? (range.minDate === range.maxDate ? range.minDate : `${range.minDate} — ${range.maxDate}`) +
        (range.undatedCount ? ` · без даты: ${range.undatedCount}` : '')
      : `Без даты: ${range.undatedCount}`;

    const bindingStatus = lastPreview.binding.status;
    const bindingLabel =
      bindingStatus === 'matched'
        ? 'Файл привязан к этому проекту'
        : bindingStatus === 'unbound'
          ? 'Новый файл (не привязан)'
          : bindingStatus === 'mismatch'
            ? `Привязан к другому проекту: ${lastPreview.binding.boundProjectName} (${lastPreview.binding.boundProjectId})`
            : 'Ошибка привязки файла';

    projectInfo.textContent = `Проект: ${manifest.project.name} (${manifest.project.id}) · ${bindingLabel}`;
    const detail = lastPreview.indexDetail;
    const scopeParts: string[] = [];
    if (lastPreview.indexScope === 'partial') {
      scopeParts.push('часть страниц не загружена');
    }
    if (detail?.failedPages) scopeParts.push(`ошибок загрузки: ${detail.failedPages}`);
    if (detail?.truncated) scopeParts.push('достигнут лимит сканирования');
    if (detail?.corruptMetaNodes) scopeParts.push(`повреждённых метаданных: ${detail.corruptMetaNodes}`);
    const scopeText = scopeParts.length
      ? ` · поиск дубликатов: ${lastPreview.indexScope === 'partial' ? 'частичный' : 'неоднозначный'} (${scopeParts.join(', ')})`
      : '';
    statsInfo.textContent = `Документов: ${manifest.documents.length} · Холстов: ${totalSlides} · Даты: ${rangeText}${scopeText}`;

    const { counts } = lastPreview;
    planInfo.textContent = [
      `К импорту: ${counts.newCount + counts.newRevisionCount + counts.retryCount}`,
      `новых: ${counts.newCount}`,
      `новых ревизий: ${counts.newRevisionCount}`,
      ...(counts.retryCount ? [`повтор после сбоя: ${counts.retryCount}`] : []),
      `пропуск дубликатов: ${counts.skippedDuplicateCount}`,
      ...(counts.skippedExistingCount ? [`пропуск существующих: ${counts.skippedExistingCount}`] : []),
    ].join(' · ');

    const calendarYearsSet = new Set<number>(lastPreview.existingCalendarYears ?? []);
    if (mode === 'calendar') {
      for (const doc of manifest.documents) {
        const h = resolveCalendarHierarchy(doc, manifest.grouping.utcOffsetMinutes);
        if (!h.undated && h.year !== null) calendarYearsSet.add(h.year);
      }
    }
    const useYearInMonthLabel = calendarYearsSet.size > 1;
    const indexBlocked = mode === 'calendar' && (lastPreview.indexScope === 'partial' || (detail?.corruptMetaNodes ?? 0) > 0);

    if (bindingStatus === 'mismatch' || bindingStatus === 'corrupt') {
      bindingWarning.hidden = false;
      bindingWarning.setAttribute('data-error', '');
      bindingWarning.textContent =
        bindingStatus === 'mismatch'
          ? `Импорт заблокирован: этот Draft привязан к проекту «${lastPreview.binding.boundProjectName}» (${lastPreview.binding.boundProjectId}). Откройте файл проекта «${manifest.project.name}».`
          : 'Импорт заблокирован: повреждены служебные метаданные привязки проекта.';
      bindRow.hidden = true;
    } else if (indexBlocked) {
      bindingWarning.hidden = false;
      bindingWarning.setAttribute('data-error', '');
      bindingWarning.textContent = (detail?.corruptMetaNodes ?? 0) > 0
        ? 'Календарный импорт заблокирован: найдены повреждённые метаданные управляемых узлов. Проверьте файл или переключитесь на legacy-режим.'
        : 'Календарный импорт заблокирован: не все страницы файла удалось проверить на дубликаты. Повторите проверку или переключитесь на legacy-режим.';
      bindRow.hidden = bindingStatus !== 'unbound';
    } else if (bindingStatus === 'unbound') {
      bindingWarning.hidden = false;
      bindingWarning.removeAttribute('data-error');
      bindingWarning.textContent = 'Файл ещё не привязан к проекту. После привязки он станет архивом только для этого проекта.';
      bindRow.hidden = false;
    } else {
      bindingWarning.hidden = true;
      bindRow.hidden = true;
    }

    docList.replaceChildren(
      ...manifest.documents.map((doc, idx) => {
        const plan = lastPreview!.items[idx];
        const bucketLabel = mode === 'calendar'
          ? (() => {
              const h = resolveCalendarHierarchy(doc, manifest.grouping.utcOffsetMinutes);
              if (h.undated) return h.monthLabel;
              return `${useYearInMonthLabel ? h.monthLabelWithYear : h.monthLabel} · ${h.weekLabel} · ${h.dayLabel}`;
            })()
          : resolveCalendarBucket(doc, mode, manifest.grouping.utcOffsetMinutes).bucketLabel;
        const actionLabel =
          plan.action === 'skip'
            ? plan.reason === 'exact-duplicate'
              ? 'пропуск (дубликат)'
              : 'пропуск (уже выгружен)'
            : plan.reason === 'new-revision'
              ? 'новая ревизия'
              : plan.reason === 'incomplete-retry'
                ? 'докачка после сбоя'
                : 'новый';
        const li = document.createElement('li');
        li.textContent = `${doc.title || doc.documentId} · ${doc.isSeries ? `серия ${doc.slideCount} х.` : '1 холст'} · ${bucketLabel} · ${actionLabel}`;
        return li;
      }),
    );

    previewBox.hidden = false;
    const toImportCount = counts.newCount + counts.newRevisionCount + counts.retryCount;
    if (toImportCount === 0) {
      let skipStatusText: string;
      if (counts.skippedDuplicateCount > 0 && counts.skippedExistingCount === 0) {
        skipStatusText = 'Все документы пакета уже находятся в этом файле Figma в той же ревизии (точные дубликаты пропущены).';
      } else if (counts.skippedDuplicateCount === 0 && counts.skippedExistingCount > 0) {
        skipStatusText = 'Все документы пакета пропущены политикой «Пропускать любые ранее выгруженные документы» (новые ревизии не импортированы).';
      } else {
        skipStatusText = 'Все документы пакета пропущены: часть как точные дубликаты, часть — по политике «Пропускать любые ранее выгруженные документы» (новые ревизии не импортированы).';
      }
      if (summarySource !== 'run') {
        bridge.setStatus(skipStatusText);
        if (bindingStatus === 'matched' && manifest.documents.length > 0) {
          const skippedDocReports = manifest.documents.map((doc, idx) => ({
            docIndex: idx,
            documentId: doc.documentId,
            title: doc.title,
            revisionId: doc.revisionId,
            outcome: 'skipped',
            reason: lastPreview!.items[idx].reason,
          }));
          const skippedSummaryMsg = [
            'Импорт не требовался (0 документов к импорту)',
            ...(counts.skippedDuplicateCount ? [`Точных дубликатов: ${counts.skippedDuplicateCount}`] : []),
            ...(counts.skippedExistingCount ? [`Пропущено существующих без обновления: ${counts.skippedExistingCount}`] : []),
          ].join(' · ');
          const skippedReport = {
            jobId: manifest.jobId,
            projectId: manifest.project.id,
            status: 'completed',
            elapsedMs: 0,
            counts: {
              imported: 0,
              skipped: manifest.documents.length,
              skippedDuplicate: counts.skippedDuplicateCount,
              skippedExisting: counts.skippedExistingCount,
              failed: 0,
              framesCreated: 0,
            },
            documents: skippedDocReports,
            diagnostics: [],
            metrics: [],
          };
          lastReportJson = JSON.stringify(skippedReport, null, 2);
          lastReportFileName = `kartochnaya-batch-${manifest.jobId}.json`;
          reportText.value = lastReportJson;
          summaryText.textContent = skippedSummaryMsg;
          reportStatus.hidden = true;
          summaryBox.hidden = false;
          summarySource = 'preview-skipped';
        } else {
          summaryBox.hidden = true;
          lastReportJson = '';
          summarySource = 'none';
        }
      }
    } else {
      if (summarySource === 'preview-skipped') {
        summaryBox.hidden = true;
        lastReportJson = '';
        summarySource = 'none';
      }
      if (summarySource !== 'run') {
        bridge.setStatus('Пакет проверен. Нажмите «Импортировать пакет».');
      }
    }
    renderControls();
  };

  async function requestInspect() {
    if (!loaded || !bridge.isConnected()) return;
    activeReqId = bridge.newRequestId();
    outSeq = 0;
    expectedInSeq = 0;
    const { manifest } = loaded;
    send({
      kind: 'batch-inspect',
      project: manifest.project,
      grouping: groupingSelect.value as BatchLayoutMode,
      policy: policySelect.value as ReimportPolicy,
      documents: manifest.documents.map(doc => ({
        documentId: doc.documentId,
        revisionId: doc.revisionId,
        contentFingerprint: doc.contentFingerprint,
      })),
    });
    const reply = await waitEvent();
    if (reply.kind === 'batch-preview') {
      lastPreview = reply;
      renderPreview();
    } else if (reply.kind === 'error') {
      const first = reply.diagnostics[0];
      bridge.setStatus(explainError(first?.code ?? 'batch.inspect-failed', first?.detail), true);
    }
  }

  async function loadFile(picked: File) {
    if (!bridge.isConnected() || running || reading || bridge.isSingleOpActive()) return;
    if (!/\.kartobatch$/i.test(picked.name)) {
      bridge.setStatus('Для пакетного импорта нужен файл .kartobatch.', true);
      return;
    }

    reading = true;
    cancelRequested = false;
    loaded = undefined;
    lastPreview = undefined;
    summarySource = 'none';
    lastReportJson = '';
    summaryBox.hidden = true;
    previewBox.hidden = true;
    pickedName.textContent = picked.name;
    bridge.setStatus('Чтение и проверка пакетного контейнера…');
    bridge.setProgress(null);
    renderControls();

    const abortSignal = { aborted: false };
    const cancelWatcher = () => {
      if (cancelRequested) abortSignal.aborted = true;
    };

    try {
      if (!picked.size || picked.size > BATCH_LIMITS.archiveBytes) {
        throw new BatchError('batch.archive-size');
      }
      const bytes = new Uint8Array(await picked.arrayBuffer());
      if (cancelRequested) throw new BatchError('operation.cancelled');

      const inspected = inspectBatchArchive(bytes);
      await validateBatchPackages(inspected, {
        signal: abortSignal,
        onProgress: (done, total) => {
          cancelWatcher();
          bridge.setProgress(done, total);
          bridge.setStatus(`Проверка вложенных карточек (${done} / ${total})…`);
        },
        yieldEvery: () => new Promise(resolve => setTimeout(resolve, 0)),
      });
      if (cancelRequested) throw new BatchError('operation.cancelled');

      loaded = inspected;
      groupingSelect.value = 'calendar';
      bindConfirm.checked = false;
      bridge.setProgress(null);
      await requestInspect();
    } catch (error) {
      loaded = undefined;
      lastPreview = undefined;
      pickedName.textContent = '';
      bridge.setProgress(null);
      const diag = error instanceof BatchError ? { code: error.code, detail: error.detail } : asDiagnostic(error, 'file.read');
      bridge.setStatus(explainError(diag.code, diag.detail), diag.code !== 'operation.cancelled');
    } finally {
      reading = false;
      cancelRequested = false;
      renderControls();
    }
  }

  async function runBatch() {
    if (!loaded || !lastPreview || running || reading || bridge.isSingleOpActive()) return;
    const { manifest, packages } = loaded;
    const mode = groupingSelect.value as BatchLayoutMode;
    const policy = policySelect.value as ReimportPolicy;
    const stopOnError = stopOnErrorCheck.checked;
    const acceptWarnings = acceptWarningsCheck.checked;
    const bindProject = lastPreview.binding.status === 'unbound' && bindConfirm.checked;

    const toImport = manifest.documents
      .map((doc, idx) => ({
        doc,
        idx,
        item: lastPreview!.items[idx],
        calendar: mode === 'calendar' ? resolveCalendarHierarchy(doc, manifest.grouping.utcOffsetMinutes) : undefined,
      }))
      .filter(entry => entry.item.action === 'import');
    if (mode === 'calendar') {
      toImport.sort((a, b) => {
        const ka = a.calendar?.sortKey ?? '9999-99-99';
        const kb = b.calendar?.sortKey ?? '9999-99-99';
        return ka < kb ? -1 : ka > kb ? 1 : a.idx - b.idx;
      });
    }
    const calendarYears = mode === 'calendar'
      ? [...new Set(toImport.map(e => e.calendar?.year).filter((y): y is number => typeof y === 'number'))].slice(0, 32)
      : undefined;
    const skippedCount = manifest.documents.length - toImport.length;
    if (!toImport.length) {
      bridge.setStatus('Нет новых или изменённых документов для импорта.');
      return;
    }

    running = true;
    cancelRequested = false;
    bridge.setBatchActive(true);
    summaryBox.hidden = true;
    reportStatus.hidden = true;
    renderControls();

    const docReports: Record<string, unknown>[] = manifest.documents
      .map((doc, idx) => ({
        docIndex: idx,
        documentId: doc.documentId,
        title: doc.title,
        revisionId: doc.revisionId,
        outcome: lastPreview!.items[idx].action === 'skip' ? 'skipped' : 'pending',
        reason: lastPreview!.items[idx].reason,
      }));

    const startTime = Date.now();
    try {
      activeReqId = bridge.newRequestId();
      outSeq = 0;
      expectedInSeq = 0;

      send({
        kind: 'batch-begin',
        jobId: manifest.jobId,
        project: manifest.project,
        grouping: mode,
        policy,
        bindProject,
        stopOnError,
        totalDocuments: toImport.length,
        calendarYears: calendarYears?.length ? calendarYears : undefined,
      });

      const readyEvt = await waitEvent();
      if (readyEvt.kind !== 'batch-ready') {
        throw new Error(readyEvt.kind === 'error' ? readyEvt.diagnostics[0]?.code ?? 'batch.begin-failed' : 'operation.stage');
      }

      let terminatedByCancel = false;
      for (let i = 0; i < toImport.length; i++) {
        if (cancelRequested) break;
        const { doc, idx, calendar } = toImport[i];
        const dayGroupSizes = remainingDayGroupSizes(toImport, i);
        const pkgBytes = packages.get(doc.packagePath);
        if (!pkgBytes) throw new BatchError('batch.package-missing', doc.packagePath);

        const bucket = resolveCalendarBucket(doc, mode, manifest.grouping.utcOffsetMinutes);
        bridge.setProgress(i, toImport.length);
        bridge.setStatus(`Импорт документа ${i + 1} / ${toImport.length}: ${doc.title || doc.documentId}…`);

        send({
          kind: 'batch-doc-start',
          dayGroupSizes,
          docIndex: idx,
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
          calendar: calendar
            ? {
                undated: calendar.undated,
                year: calendar.year ?? undefined,
                month: calendar.month ?? undefined,
                day: calendar.day ?? undefined,
                dateKey: calendar.dateKey ?? undefined,
                monthKey: calendar.monthKey,
                monthLabel: calendar.monthLabel,
                monthLabelWithYear: calendar.monthLabelWithYear,
                monthSortKey: calendar.monthSortKey,
                weekKey: calendar.weekKey ?? undefined,
                weekLabel: calendar.weekLabel ?? undefined,
                weekSortKey: calendar.weekSortKey ?? undefined,
                dayKey: calendar.dayKey ?? undefined,
                dayLabel: calendar.dayLabel ?? undefined,
                daySortKey: calendar.daySortKey ?? undefined,
              }
            : undefined,
          slideCount: doc.slideCount,
          size: pkgBytes.length,
          sha: sha256Hex(pkgBytes),
          acceptWarnings,
          fault: bridge.getFault(),
        });

        let ackEvt = await waitEvent();
        while (ackEvt.kind === 'ack') {
          if (cancelRequested) break;
          if (ackEvt.offset === pkgBytes.length) break;
          const chunk = nextChunk(pkgBytes, ackEvt.offset, CHUNK);
          send({ kind: 'chunk', offset: ackEvt.offset, bytes: chunk });
          ackEvt = await waitEvent();
        }
        if (ackEvt.kind === 'error') {
          const code = ackEvt.diagnostics[0]?.code ?? 'batch.transfer-failed';
          throw new BatchError(code);
        }
        if (cancelRequested) {
          send({ kind: 'cancel' });
          await waitEvent().catch(() => undefined);
          terminatedByCancel = true;
          break;
        }

        send({ kind: 'batch-doc-finish' });
        const doneEvt = await waitEvent();
        if (doneEvt.kind === 'error') {
          const code = doneEvt.diagnostics[0]?.code ?? 'batch.doc-failed';
          throw new BatchError(code);
        }
        if (doneEvt.kind === 'batch-doc-done') {
          const rec = docReports[idx];
          rec.outcome = doneEvt.status;
          if (doneEvt.reason) rec.reason = doneEvt.reason;
          rec.frameCount = doneEvt.frameCount;
          rec.bucketLabel = doneEvt.bucketLabel;
          rec.diagnostics = doneEvt.diagnostics;
          if (doneEvt.status === 'failed' && stopOnError) {
            break;
          }
        }
      }

      if (terminatedByCancel) {
        const importedSoFar = docReports.filter(d => d.outcome === 'imported').length;
        const failedSoFar = docReports.filter(d => d.outcome === 'failed').length;
        const framesSoFar = docReports.reduce((s, d) => s + (typeof d.frameCount === 'number' ? d.frameCount : 0), 0);
        showSummary({
          kind: 'batch-summary',
          status: 'cancelled',
          jobId: manifest.jobId,
          projectId: manifest.project.id,
          imported: importedSoFar,
          skipped: skippedCount,
          failed: failedSoFar,
          framesCreated: framesSoFar,
          diagnostics: [{ code: 'operation.cancelled', path: '', detail: undefined, layerName: undefined }],
          metrics: [],
          hashes: undefined,
        }, skippedCount, docReports, Date.now() - startTime);
        running = false;
        bridge.setBatchActive(false);
        await requestInspect().catch(() => undefined);
        return;
      }

      send({ kind: 'batch-complete', cancelled: cancelRequested });

      const summaryEvt = await waitEvent();
      if (summaryEvt.kind === 'batch-summary') {
        const totalSkipped = docReports.filter(d => d.outcome === 'skipped').length;
        showSummary(summaryEvt, totalSkipped, docReports, Date.now() - startTime);
        // Refresh preview so counts reflect imported docs immediately
        running = false;
        bridge.setBatchActive(false);
        await requestInspect().catch(() => undefined);
      } else if (summaryEvt.kind === 'error') {
        const first = summaryEvt.diagnostics[0];
        bridge.setStatus(explainError(first?.code ?? 'batch.summary-failed', first?.detail), first?.code !== 'operation.cancelled');
      }
    } catch (error) {
      const diag = error instanceof BatchError ? { code: error.code, detail: error.detail } : asDiagnostic(error, 'batch.failed');
      bridge.setStatus(explainError(diag.code, diag.detail), diag.code !== 'operation.cancelled');
    } finally {
      running = false;
      cancelRequested = false;
      waiter = undefined;
      bridge.setProgress(null);
      bridge.setBatchActive(false);
      renderControls();
    }
  }

  function showSummary(
    summary: BatchSummaryEvent,
    skippedCount: number,
    docReports: Record<string, unknown>[],
    elapsedMs: number,
  ) {
    const statusLabels: Record<BatchSummaryEvent['status'], string> = {
      completed: 'Пакетный импорт завершён',
      partial: 'Пакетный импорт завершён частично (есть ошибки в отдельных документах)',
      cancelled: 'Пакетный импорт отменён (ранее завершённые документы сохранены)',
      'stopped-on-error': 'Пакет остановлен на ошибке документа',
      failed: 'Пакетный импорт не выполнен',
    };
    const skippedDuplicate = docReports.filter(d => d.outcome === 'skipped' && d.reason === 'exact-duplicate').length;
    const skippedExisting = docReports.filter(d => d.outcome === 'skipped' && d.reason === 'existing-document-skipped').length;
    const skipParts = [
      `Пропущено: ${skippedCount}`,
      ...(skippedExisting ? [`(дубликатов: ${skippedDuplicate}, существующих без обновления: ${skippedExisting})`] : []),
    ].join(' ');
    const msg = `${statusLabels[summary.status]} · Импортировано: ${summary.imported} · ${skipParts} · Ошибок: ${summary.failed} · Фреймов: ${summary.framesCreated}`;
    bridge.setStatus(msg, summary.status === 'failed' || summary.status === 'stopped-on-error');
    summaryText.textContent = msg;

    const fullReport = {
      jobId: summary.jobId,
      projectId: summary.projectId,
      status: summary.status,
      elapsedMs,
      counts: {
        imported: summary.imported,
        skipped: skippedCount,
        skippedDuplicate,
        skippedExisting,
        failed: summary.failed,
        framesCreated: summary.framesCreated,
      },
      documents: docReports,
      diagnostics: summary.diagnostics,
      metrics: summary.metrics,
    };
    lastReportJson = JSON.stringify(fullReport, null, 2);
    lastReportFileName = `kartochnaya-batch-${summary.jobId}.json`;
    reportText.value = lastReportJson;
    summarySource = 'run';
    summaryBox.hidden = false;
  }

  function handleEvent(message: Event): boolean {
    if (message.request !== activeReqId || activeReqId === 0) return false;
    if (message.seq < expectedInSeq) return true;
    if (message.seq !== expectedInSeq && message.kind !== 'error') {
      waiter?.reject(new BatchError('transport.sequence'));
      waiter = undefined;
      return true;
    }
    expectedInSeq++;
    if (message.kind === 'progress') {
      if (message.total) bridge.setProgress(message.done, message.total);
      return true;
    }
    const currentWaiter = waiter;
    waiter = undefined;
    currentWaiter?.resolve(message);
    return true;
  }

  fileInput.addEventListener('change', () => {
    const picked = fileInput.files?.[0];
    fileInput.value = '';
    if (picked) void loadFile(picked);
  });
  groupingSelect.addEventListener('change', () => renderPreview());
  policySelect.addEventListener('change', () => {
    if (loaded && !running && !reading) {
      summarySource = 'none';
      void requestInspect();
    }
  });
  bindConfirm.addEventListener('change', renderControls);
  runBtn.addEventListener('click', () => void runBatch());
  cancelBtn.addEventListener('click', () => {
    if (reading || running) {
      cancelRequested = true;
      bridge.setStatus('Отмена пакетной операции…');
      renderControls();
    }
  });

  copyReportBtn.addEventListener('click', async () => {
    if (!lastReportJson) return;
    try {
      await navigator.clipboard.writeText(lastReportJson);
      reportStatus.textContent = 'Отчёт скопирован в буфер обмена.';
    } catch {
      reportText.focus();
      reportText.select();
      reportStatus.textContent = 'Скопируйте выделенный отчёт вручную.';
    }
    reportStatus.hidden = false;
  });

  downloadReportBtn.addEventListener('click', () => {
    if (!lastReportJson) return;
    const blob = new Blob([lastReportJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = lastReportFileName;
    document.body.append(a);
    a.click();
    a.remove();
    reportStatus.textContent = 'Скачивание отчёта началось.';
    reportStatus.hidden = false;
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  return {
    picker,
    fileInput,
    loadFile,
    handleEvent,
    renderControls,
    isBusy: () => running || reading,
  };
}
