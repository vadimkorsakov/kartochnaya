import { estimateKartochnayaDestination, planKartochnayaImport, stageKartochnayaDocuments, exchangeFontKey } from '../exchange/adapters/kartochnaya-import.mjs';
import { describeExchangeDiagnostic, exchangeDiagnosticLevel } from '../exchange/adapters/kartochnaya-diagnostics.mjs';
import { createBrowserExchangeFonts } from '../exchange/adapters/browser-fonts.mjs';
import { validateBrowserRaster } from '../exchange/adapters/browser-raster.mjs';
import { robotoFallbacks } from '../exchange/font-fallback.mjs';
import { installFigmaBatchExport } from './figma-batch-ui.mjs';

function formatExchangeSize(bytes) {
  const mib = bytes / 1024 ** 2;
  const format = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 });
  return mib < .1 ? format.format(bytes / 1024) + ' КиБ' : format.format(mib) + ' МиБ';
}
const errorText = {
  ConstraintError: 'Занят идентификатор нового документа. Повторите импорт.',
  QuotaExceededError: 'В браузере недостаточно места для новых документов.',
  AbortError: 'Браузер прервал сохранение. Попробуйте ещё раз.',
  InvalidStateError: 'Хранилище закрыто. Перезагрузите приложение и повторите импорт.',
};

export function installFigmaExchange({
  getProjects, getFonts, systemFonts, getProjectId, getContext, getReservedIds, generateId,
  canImport, createExport, saveDocuments, publishDocuments, openDocument, download, report,
  getCloudSync,
}) {
  const get = id => document.getElementById(id);
  const dialog = get('figmaExchangeDialog');
  const input = get('figmaExchangeInput');
  const status = get('figmaExchangeStatus');
  const title = get('figmaExchangeTitle');
  const summary = get('figmaExchangeItems');
  const scope = get('figmaExchangeScope');
  const scopeSelect = get('figmaExchangeScopeSelect');
  const issues = get('figmaExchangeIssues');
  const details = get('figmaExchangeDetails');
  const messages = get('figmaExchangeMessages');
  const fontFields = get('figmaExchangeFonts');
  const destination = get('figmaExchangeDestination');
  const project = get('figmaExchangeProject');
  const documentType = get('figmaExchangeDocumentType');
  const close = get('figmaExchangeClose');
  const cancel = get('figmaExchangeCancel');
  const confirm = get('figmaExchangeConfirm');
  let active, pickerProjectId, batchBusy = false;
  const batchExport = installFigmaBatchExport({
    getProjects,
    getProjectId,
    getContext,
    getFonts,
    getCloudSync,
    createExport,
    download,
    report,
    isSingleOpActive: () => Boolean(active),
    onActiveChange: busy => { batchBusy = Boolean(busy); },
  });
  const current = session => active === session && !session.controller.signal.aborted;
  const item = (parent, tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  };

  function showDiagnostics(diagnostics) {
    issues.replaceChildren();
    messages.replaceChildren();
    issues.hidden = details.hidden = !diagnostics.length;
    details.querySelector('summary').textContent = 'Подробности проверки (' + diagnostics.length + ')';
    details.open = false;
    const groups = new Map();
    const layerTypes = { rect: 'прямоугольник', circle: 'эллипс', ellipse: 'эллипс', text: 'текст',
      vector: 'вектор', line: 'линия', image: 'фото', raster: 'растр', group: 'группа' };
    for (const entry of diagnostics) {
      const reason = describeExchangeDiagnostic({ ...entry, layerName: undefined });
      const level = exchangeDiagnosticLevel(entry);
      const heading = level === 'info' ? 'Сведения' : level === 'warning' ? 'Предупреждение' : 'Ошибка';
      const label = entry.layerName && ('«' + entry.layerName + '»' +
        (layerTypes[entry.layerType] ? ' (' + layerTypes[entry.layerType] + ')' : ''));
      const key = heading + ' · ' + reason;
      const group = groups.get(key) ?? { heading, reason, layers: new Set(), count: 0, substitutions: [] };
      group.count++;
      if (label) group.layers.add(label);
      if (entry.code === 'import.font-substituted') group.substitutions.push(entry.detail);
      groups.set(key, group);
      item(messages, 'li', [label, entry.code, entry.path, entry.detail].filter(Boolean).join(' · '));
    }
    for (const { heading, reason, layers, count, substitutions } of groups.values()) {
      const names = [...layers].slice(0, 3).join(', ');
      const remaining = layers.size - 3;
      const row = item(issues, 'li', heading + ' · ' + (names ? names + (remaining > 0 ? ' и ещё ' + remaining : '') + '. ' : '') +
        reason + (count > 1 ? ' (' + count + ')' : ''));
      if (substitutions.length) {
        const list = item(row, 'ul', '');
        for (const substitution of substitutions) item(list, 'li', substitution);
      }
    }
  }

  function showFailure(session, error) {
    if (!current(session)) return;
    if (error.diagnostic) {
      showDiagnostics([error.diagnostic]);
      status.textContent = describeExchangeDiagnostic(error.diagnostic);
      if (['version.unsupported', 'capability.unsupported'].includes(error.diagnostic.code)) {
        const detail = {};
        document.dispatchEvent(new CustomEvent('karto-exchange-reader-unsupported', { detail }));
        if (detail.update) {
          item(issues, 'li', 'Доступно обновление КАРТОЧНОЙ. После обновления выберите файл ещё раз.');
          const update = item(issues.lastElementChild, 'button', 'Обновить');
          update.type = 'button';
          update.onclick = detail.update;
        }
      }
    } else {
      status.textContent = errorText[error.name] ?? 'Операцию не удалось завершить. Попробуйте ещё раз.';
      showDiagnostics([{ severity: 'error', code: error.name || 'Error', detail: error.message }]);
    }
    cancel.textContent = 'Закрыть';
    close.disabled = cancel.disabled = false;
    confirm.hidden = true;
    session.phase = 'failed';
  }

  function reset(operation, text) {
    if (active) return;
    const session = { controller: new AbortController(), phase: 'preparing', context: getContext() };
    session.closed = new Promise(resolve => { session.finish = resolve; });
    active = session;
    title.textContent = operation;
    status.textContent = text;
    summary.replaceChildren();
    fontFields.replaceChildren();
    showDiagnostics([]);
    destination.hidden = confirm.hidden = scope.hidden = true;
    close.disabled = cancel.disabled = project.disabled = documentType.disabled = false;
    cancel.textContent = 'Отмена';
    confirm.onclick = null;
    dialog.showModal();
    return session;
  }

  function dismiss() {
    if (active?.phase === 'commit') return;
    active?.controller.abort();
    active?.finish();
    active = undefined;
    confirm.onclick = null;
    project.onchange = scopeSelect.onchange = documentType.onchange = null;
    fontFields.replaceChildren();
    dialog.close();
  }
  close.onclick = cancel.onclick = dismiss;
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  window.addEventListener('pagehide', dismiss);

  function openImport(file, projectId) {
    if (active || batchBusy) { report('Завершите или отмените текущую операцию с Figma'); return; }
    if (!canImport()) return;
    const session = reset('Импорт из Figma', 'Проверяем файл…');
    void prepareImport(file, session, projectId);
    return session.closed;
  }

  async function prepareImport(file, session, projectId) {
    const { signal } = session.controller;
    try {
      // Draw the progress state before synchronous ZIP validation.
      await new Promise(resolve => setTimeout(resolve, 0));
      const plan = await planKartochnayaImport(file, {
        signal, validatePixels: validateBrowserRaster, progress(phase, count, total) {
          if (current(session) && phase === 'pixels') status.textContent = `Проверяем изображения ${count} из ${total}…`;
        },
      });
      if (!current(session)) return;
      status.textContent = 'Проверяем шрифты…';
      const catalog = createBrowserExchangeFonts(getFonts(), document.fonts, systemFonts);
      const faces = new Map(), missing = [];
      await Promise.all(plan.requiredFonts.map(async font => {
        const match = await catalog.resolve(font);
        if (match) faces.set(exchangeFontKey(font), match);
      }));
      for (const font of plan.requiredFonts) if (!faces.has(exchangeFontKey(font))) missing.push(font);
      const choices = missing.length ? await catalog.choices() : [];
      if (!current(session)) return;
      const sourceType = plan.documents[0].type;
      documentType.options[0].hidden = plan.documents.every(doc => doc.type === sourceType);
      documentType.value = documentType.options[0].hidden ? sourceType : 'source';
      const getType = () => documentType.value === 'source' ? undefined : documentType.value;
      project.replaceChildren();
      for (const { id, name } of getProjects()) {
        const option = item(project, 'option', name);
        option.value = id;
      }
      project.value = projectId || getProjectId();
      destination.hidden = false;
      const faceLabel = ({ family, label, style, face }) => (label ?? family) + ' / ' + (face ?? style);
      const selections = [];
      if (missing.length) {
        const substitutions = item(fontFields, 'details', '');
        item(substitutions, 'summary', 'Изменить подстановки шрифтов');
        const filter = item(substitutions, 'input', '');
        filter.type = 'search';
        filter.placeholder = 'Семейство или начертание';
        filter.setAttribute('aria-label', 'Поиск шрифта для замены');
        for (const font of missing) {
          const row = item(substitutions, 'label', 'Замена для ' + faceLabel(font));
          const select = item(row, 'select', '');
          const best = robotoFallbacks(font.style, choices)[0];
          const selected = best ? String(choices.indexOf(best)) : '';
          selections.push({ font, select, selected });
        }
        substitutions.open = selections.some(({ selected }) => !selected);
        const renderChoices = () => {
          const words = filter.value.trim().toLowerCase().split(/\s+/);
          for (const { select, selected } of selections) {
            select.replaceChildren();
            item(select, 'option', 'Выберите начертание').value = '';
            for (const [i, choice] of choices.entries()) {
              const label = faceLabel(choice);
              if (String(i) === selected || words.every(word => label.toLowerCase().includes(word)))
                item(select, 'option', label).value = String(i);
            }
            select.value = selected;
          }
        };
        filter.oninput = renderChoices;
        renderChoices();
      }
      function updateConfirm() {
        confirm.disabled = !project.value || selections.some(({ selected }) => !selected);
        summary.replaceChildren();
        for (const { title, type, slides } of plan.documents) {
          const target = getType() ?? type;
          const dims = slides.map(({ label, width, height }) => (slides.length > 1 ? label + ' · ' : '') + width + ' × ' + height);
          item(summary, 'li', (target === 'card' ? 'Карточка' : 'Шаблон') +
            ' «' + (title || 'Без названия') + '» · ' + dims.join(', '));
        }
        const diagnostics = [...plan.diagnostics, ...selections.map(({ font, selected }) => ({
          severity: 'warning', code: selected ? 'import.font-substituted' : 'import.font-missing', path: font.path,
          detail: faceLabel(font) + (selected ? ' → ' + faceLabel(choices[Number(selected)]) : ''),
        }))];
        try {
          const estimate = estimateKartochnayaDestination(plan, getType());
          status.textContent = (missing.length && !choices.length ? 'Загрузите шрифт в разделе «Мои шрифты» и откройте файл снова. ' : '') +
            `Размер после подготовки — до ${formatExchangeSize(estimate.storedBytes)}.`;
        } catch (error) {
          confirm.disabled = true;
          status.textContent = describeExchangeDiagnostic(error.diagnostic);
          diagnostics.push(error.diagnostic);
        }
        showDiagnostics(diagnostics);
      }
      project.onchange = documentType.onchange = updateConfirm;
      for (const selection of selections) selection.select.onchange = () => {
        selection.selected = selection.select.value;
        updateConfirm();
      };
      session.phase = 'review';
      confirm.hidden = false;
      confirm.textContent = 'Импортировать';
      updateConfirm();
      confirm.onclick = async () => {
        if (!current(session) || session.phase !== 'review' || confirm.disabled) return;
        session.phase = 'staging';
        confirm.disabled = project.disabled = documentType.disabled = true;
        for (const { font, select, selected } of selections) {
          select.disabled = true;
          faces.set(exchangeFontKey(font), choices[Number(selected)]);
        }
        try {
          const selected = project.value;
          const target = getProjects().find(entry => entry.id === selected);
          if (!target) throw Object.assign(new Error('Проект недоступен'), { diagnostic: { code: 'import.destination', path: '/project' } });
          const { id, createdAt, name } = target;
          status.textContent = 'Подготавливаем редактируемые копии…';
          await new Promise(resolve => setTimeout(resolve, 0));
          const documents = await stageKartochnayaDocuments(plan, {
            signal, projectId: id, destinationType: getType(), generateId, reservedIds: getReservedIds(), faces,
            progress(phase, count, total) {
              if (current(session)) status.textContent = `Подготавливаем изображения ${count} из ${total}…`;
            },
          });
          if (!current(session)) return;
          status.textContent = 'Проверяем проект и сохраняем текущие изменения…';
          await saveDocuments({ id, createdAt }, documents, session.context, signal, () => {
            session.phase = 'commit';
            close.disabled = cancel.disabled = true;
            status.textContent = 'Сохраняем копии в хранилище…';
          });
          session.phase = 'saved';
          publishDocuments(documents);
          status.textContent = `Создано документов — ${documents.length}. Проект «${name}».`;
          close.disabled = cancel.disabled = false;
          cancel.textContent = 'Готово';
          confirm.disabled = false;
          confirm.textContent = documents.length > 1 ? 'Открыть первый документ' : 'Открыть документ';
          confirm.onclick = () => { dismiss(); openDocument(documents[0]); };
        } catch (error) { showFailure(session, error); }

      };
    } catch (error) { showFailure(session, error); }
  }

  function exportFile(source) {
    const session = reset('Экспорт в Figma', 'Подготавливаем активный холст…');
    if (!session) return;
    scope.hidden = (source.slides?.length ?? 1) < 2;
    scopeSelect.value = 'current';
    const prepare = async () => {
      const allSlides = scopeSelect.value === 'series';
      scopeSelect.disabled = confirm.hidden = true;
      status.textContent = allSlides ? 'Подготавливаем всю серию…' : 'Подготавливаем активный холст…';
      summary.replaceChildren();
      showDiagnostics([]);
      cancel.textContent = 'Отмена';
      try {
        const result = await createExport(session.controller.signal, allSlides, source);
        if (!current(session)) return;
        showDiagnostics(result.diagnostics);
        if (!result.ok) {
          status.textContent = 'Экспорт остановлен. Проверьте сообщения о слоях и документе.';
          cancel.textContent = 'Закрыть';
          return;
        }
        for (const { name, width, height } of result.slides) {
          item(summary, 'li', name + ' · ' + width + ' × ' + height);
        }
        status.textContent = result.name + ' · ' + formatExchangeSize(result.bytes.byteLength) + ' · Готово к скачиванию.';
        confirm.disabled = confirm.hidden = false;
        confirm.textContent = 'Скачать .kartofx';
        confirm.onclick = () => {
          download(new Blob([result.bytes], { type: 'application/zip' }), result.name);
          dismiss();
        };
      } catch (error) { showFailure(session, error); }
      finally { if (current(session)) scopeSelect.disabled = false; }
    };
    scopeSelect.onchange = prepare;
    void prepare();
  }

  input.onchange = () => {
    const file = input.files[0];
    input.value = '';
    if (file) openImport(file, pickerProjectId);
    pickerProjectId = undefined;
  };
  input.oncancel = () => { pickerProjectId = undefined; };
  return {
    openImport,
    chooseFile(projectId) {
      if (active || batchBusy) { report('Завершите или отмените текущую операцию с Figma'); return; }
      pickerProjectId = projectId;
      input.click();
    },
    exportFile(source) { if (!active && !batchBusy) void exportFile(source); else report('Операция с Figma уже открыта'); },
    openBatchExport: batchExport.open,
  };
}
