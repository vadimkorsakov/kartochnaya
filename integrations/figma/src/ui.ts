import { pluginBuildInfo, sameBuild, type BuildInfo } from './build-info.ts';
import { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { decodeBrowserRaster } from './browser-raster.ts';
import { asDiagnostic, fontKey, GateError, type Asset, type Diagnostic, type Font } from './model.ts';
import {
  CHUNK, event, IDLE_MS, LIMITS, MAX_BYTES, nextChunk, PNG_BYTES, PREFLIGHT_MS, PROBE_CHUNKS, PROBE_SIZES, sha256Hex, Transfer, VERSION,
  SHA_BENCHMARK_SIZES, SHA_BENCHMARK_TIMEOUT_MS,
  type ChunkSize, type CommandBody, type Event, type Fault, type HashSample, type Metric,
} from './protocol.ts';

declare const __F2_DEV__: boolean;

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const build = pluginBuildInfo(__F2_DEV__);
let mainBuild: BuildInfo | undefined;
const buildType = build.type === 'qa' ? 'QA' : 'Production';
element('build-info').textContent = `v${build.version} · ${build.sha.slice(0, build.sha === 'local/unknown' ? undefined : 8)} · ${buildType}`;
element('copy-build').addEventListener('click', async () => {
  const details = element<HTMLTextAreaElement>('build-details');
  const message = element('build-message');
  details.value = JSON.stringify({ ui: build, main: mainBuild ?? null, protocol: VERSION }, null, 2);
  try {
    await navigator.clipboard.writeText(details.value);
    details.hidden = true;
    message.textContent = 'Диагностика скопирована.';
  } catch {
    details.hidden = false;
    details.focus();
    details.select();
    message.textContent = 'Скопируйте выделенную диагностику.';
  }
  message.hidden = false;
});
const file = element<HTMLInputElement>('file');
const accept = element<HTMLInputElement>('accept');
const apply = element<HTMLButtonElement>('apply');
const cancel = element<HTMLButtonElement>('cancel');
const exportButton = element<HTMLButtonElement>('export');
const png = element<HTMLButtonElement>('png');
const download = element<HTMLButtonElement>('download');
const probe = document.querySelector<HTMLButtonElement>('#probe');
const inspect = document.querySelector<HTMLButtonElement>('#inspect');
const shaBenchmark = __F2_DEV__ ? element<HTMLButtonElement>('sha-benchmark') : null;
const shaReport = __F2_DEV__ ? element<HTMLTextAreaElement>('sha-report') : null;
const shaCopy = __F2_DEV__ ? element<HTMLButtonElement>('sha-copy') : null;
const status = element('status');
const progress = element<HTMLProgressElement>('progress');
const review = element('review');
const modes = ['import', 'export'] as const;
let mode: typeof modes[number] = 'import';
for (const value of modes) element('mode-' + value).addEventListener('click', () => {
  if (current || mode === value) return;
  mode = value;
  for (const key of modes) {
    element(key + '-panel').hidden = key !== mode;
    element('mode-' + key).setAttribute('aria-pressed', String(key === mode));
  }
  showDiagnostics([]);
  setStatus(mode === 'import' ? 'Выберите файл .kartofx.' : selectionStatus());
  controls();
});
const session = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');

type Format = 'kartofx' | 'png' | 'probe';
type State = 'reading' | 'sending' | 'preflight' | 'ready' | 'applying' | 'exporting' | 'downloading' | 'cancel-pending' | 'benchmarking';
type Review = Extract<Event, { kind: 'review' }>;
type FaceInput = { from: Font; to?: Font; search: HTMLInputElement; select: HTMLSelectElement };
type Operation = {
  id: number; inSeq: number; outSeq: number; state: State; scope: 'import' | 'inspect' | 'benchmark' | Format; signal: AbortController;
  expectedOffset: number; upload?: Uint8Array; received?: Transfer; result?: Uint8Array<ArrayBuffer>; format?: Format;
  probe?: { chunk: ChunkSize; prepare: number; hash: number; copy: number; ack: number; upload: number;
    download: number; waitingSince: number; roundTripSince: number };
  hashStats?: Sha256Stats; fileName?: string; browserDecodeMs?: number;
  benchmarkStep?: string; benchmarkResult?: string;
  review?: Review; faces: Map<string, FaceInput>; timer?: number; started: number; chunks: number; browserPixelMs: number;
};
type BenchmarkStep = { kind: 'sha' | 'echo'; size: number };
let performanceRun: { steps: BenchmarkStep[]; reports: string[] } | undefined;
let benchmarkReport = '';
const exchangeReports = new Map<Operation['scope'], string>();
const f61EchoMs = new Map([[1, 1068], [8, 8554], [24, 25343]]);

let current: Operation | undefined;
let request = 0, connected = false, dev = false, buildMismatch = false;
let queued: File | undefined;
const isActive = (op: Operation) => current === op;
let readyFile: { blob: Blob; name: string } | undefined;

const explanations: Record<string, string> = {
  'transport.profile': 'Этот профиль транспорта доступен только для теста передачи.',
  'transport.size': 'Файл превышает лимит 24 МиБ или пуст.',
  'transport.sequence': 'Порядок передачи нарушен.',
  'transport.hash': 'Контрольные суммы переданных байтов различаются.',
  'transport.incomplete': 'Получена только часть файла.',
  'image.pixels': 'Не удалось полностью декодировать пиксели.',
  'image.inflate-size': 'Распакованный растр превышает заявленный размер.',
  'image.exif': 'Изображение содержит метаданные EXIF. Профиль F2 отклоняет их.',
  'image.jpeg-profile': 'Поддерживается базовый JPEG с одним сканом и без restart-маркеров.',
  'image.host-dimensions': 'Размер изображения в Figma отличается от размера в пакете.',
  'zip.crc': 'Контрольная сумма ZIP не совпала. Пакет повреждён.',
  'operation.cancelled': 'Операция отменена.',
  'operation.context': 'Страница или выделение изменились. Запустите проверку заново.',
  'operation.timeout': 'Истекло время операции.',
  'font.substituted': 'Подстановка шрифтов',
  'font.substitute-unavailable': 'Указанное начертание не удалось загрузить.',
  'value.unexpected-field': 'Свойство пакета выходит за профиль обмена.',
  'import.more-warnings': 'У пакета есть дополнительные предупреждения.',
  'projection.node-budget': 'Выберите меньше холстов. Составные линии увеличивают количество слоёв в Figma.',
  'projection.clip-hint': 'Связь обтравки или границы не переносится.',
  'projection.crop': 'Кадрирование CROP пока не поддерживается.',
  'projection.affine': 'Преобразование содержит масштаб или сдвиг осей.',
  'projection.host-transform': 'Figma изменила размеры или координаты при создании слоя.',
  'projection.vector-corners': 'Figma изменила контур скруглённых углов.',
  'export.gradient-mode': 'Используйте линейный или круговой градиент.',
  'export.gradient-stops': 'Число точек градиента выходит за пределы профиля.',
  'export.gradient-transform': 'Геометрия градиента выходит за пределы профиля.',
  'export.effect-stack': 'Оставьте до четырёх совместимых эффектов, включая не более одного размытия слоя.',
  'export.effect-type': 'Доступны размытие слоя, внешняя или внутренняя тень.',
  'export.effect-radius': 'Задайте радиус в пределах указанного диапазона.',
  'export.effect-blur': 'Выберите обычное размытие слоя.',
  'export.effect-spread': 'Задайте целое расширение в пределах указанного диапазона.',
  'export.effect-blend': 'Выберите обычный режим наложения тени.',
  'export.effect-transform': 'Выровняйте оси родительской группы и холста.',
  'export.effect-silhouette': 'Задайте непрозрачный слой со сплошной непрозрачной заливкой и обводкой.',
  'export.effect-offset': 'Задайте смещения тени от −500 до 500 px.',
  'export.effect-alpha': 'Задайте непрозрачность цвета тени от 0 до 100%.',
  'effect.stack-projection': 'Порядок эффектов сохранится. Композитинг может отличаться в Figma и КАРТОЧНОЙ.',
  'effect.alpha-shadow': 'Тень останется редактируемой. Смешивание полупрозрачных краёв может отличаться.',
  'effect.soft-edge': 'Мягкий край эффекта может отличаться в Figma и КАРТОЧНОЙ.',
  'effect.spread-edge': 'Форма края расширенной тени может отличаться в Figma и КАРТОЧНОЙ.',
  'text.typography-recovery': 'Правила типографики сохранятся для возврата. В Figma виден исходный редактируемый текст.',
  'text.case-recovery': 'Регистр сохранится для возврата. В Figma виден исходный регистр.',
  'text.baseline-recovery': 'Индексы сохранятся для возврата. В Figma текст будет стоять на обычной базовой линии.',
  'text.paragraph-recovery': 'Figma покажет нативный список со своими маркерами. Настройки КАРТОЧНОЙ сохранятся для возврата.',
  'text.recovery-budget': 'Часть настроек текста превышает лимит восстановления. Нативный текст доступен.',
  'text.fixed-box': 'Файл сохранит текущие размеры текстового блока.',
  'text.decoration-skip-ink': 'В КАРТОЧНОЙ линия декорации может проходить поверх глифов.',
  'export.crop': 'Кадрирование использует скос, неравномерный или недопустимый масштаб.',
  'export.stroke': 'Используйте обводку по центру, базовый стык и поддерживаемый ритм штрихов.',
  'export.vector': 'Сеть контура использует неподдерживаемые области, узлы или обводку.',
  'export.series-template': 'Экспортируйте шаблоны отдельными документами.',
  'export.unsupported': 'Свойства слоя выходят за пределы профиля обмена.',
  'projection.order': 'Порядок слоёв в Figma отличается от пакета.',
  'rollback.complete': 'Все узлы этой операции удалены.',
  'rollback.remaining': 'Откат неполный. Указан ID оставшегося узла.',
  'rollback.count': 'Всего узлов осталось после отката.',
  'export.selection': 'Выберите от одного до 16 поддерживаемых фреймов.',
  'export.png-selection': 'Для PNG выберите один фрейм.',
  'export.png-budget': 'PNG превышает допустимый размер.',
  'projection.list-markers': 'Figma задаёт вид нативных маркеров. Цвет, масштаб и отступ могут отличаться.',
  'export.text-clip-structure': 'Структура рамки обрезки была изменена. Проверьте вложенный текстовый слой.',
  'projection.text-height': 'Figma вернула некорректную высоту редактируемого текста.',
  'projection.list-indexing': 'Не удалось определить диапазоны списка Unicode на этом хосте.',
  'export.list-ranges': 'Figma вернула неоднозначные границы списка. Исходный слой сохранён.',
  'projection.list': 'Figma изменила границы списка. Импорт отменён.',
  'export.font-descriptor': 'Некорректное семейство, начертание или значения осей шрифта.',
  'export.font-axes': 'Изменённые оси вариативного шрифта выходят за профиль .kartofx.',
  'export.font-axes-unverified': 'Figma не подтвердила параметры именованного начертания.',
  'dev.text-selection': 'Выберите один текстовый слой внутри тестовой карточки.',
  'dev.text-report-size': 'Отчёт выбранного слоя превышает диагностический лимит.',
  ...(__F2_DEV__ && { 'dev.sha256-mismatch': 'Реализации SHA‑256 вернули разные хеши. Сравнение остановлено.' }),
  'dev.fault': 'Сработал выбранный тестовый сбой.',
};

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '') => {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
};
const setStatus = (text: string, error = false) => {
  status.textContent = text;
  status.toggleAttribute('data-error', error);
};

function showDiagnostics(diagnostics: Diagnostic[]) {
  const groups = new Map<string, { code: string; layerName?: string; rows: Map<string, number> }>();
  for (const { code, path, detail, layerName } of diagnostics) {
    const key = JSON.stringify([code, layerName]);
    const group = groups.get(key) ?? { code, layerName, rows: new Map<string, number>() };
    const row = [path, detail].filter(Boolean).join(' · ');
    group.rows.set(row, (group.rows.get(row) ?? 0) + 1);
    groups.set(key, group);
  }
  element('diagnostics').replaceChildren(...Array.from(groups.values(), ({ code, layerName, rows }) => {
    const details = node('details');
    if (code === 'font.substituted') {
      const notice = node('div');
      notice.className = 'font-notice';
      notice.append(node('strong', explanations[code]));
      for (const label of rows.keys()) notice.append(node('p', label));
      return notice;
    }
    const count = [...rows.values()].reduce((sum, n) => sum + n, 0);
    const title = explanations[code] ?? 'Не удалось перенести свойство слоя или пакета.';
    details.append(node('summary', (layerName ? `«${layerName}» — ` : '') + title + ' (' + count + ')'), node('code', code));
    const list = node('ul');
    for (const [object, copies] of rows) {
      if (object) list.append(node('li', object + (copies > 1 ? ' × ' + copies : '')));
    }
    details.append(list);
    return details;
  }));
}

const exportMode = element<HTMLSelectElement>('exportMode');
const exportFrame = element<HTMLSelectElement>('exportFrame');
const exportSeriesName = element<HTMLInputElement>('exportSeriesName');
let selectedFrames: { id: string; name: string; width: number; height: number }[] | undefined;

function exportFrames() {
  const frames = selectedFrames ?? [];
  if (exportMode.value !== 'one') return frames;
  return frames.filter(frame => frame.id === exportFrame.value).slice(0, 1);
}

function showSelection() {
  const count = selectedFrames?.length ?? 0;
  element('exportChoices').hidden = count < 2;
  element('exportSelectionHelp').hidden = count > 0;
  element('exportFrameField').hidden = exportMode.value !== 'one';
  element('exportSeriesField').hidden = exportMode.value !== 'series';
  const display = element('exportFrames');
  display.hidden = !count;
  display.replaceChildren();
  const frames = exportFrames();
  for (const [index, frame] of frames.entries()) {
    const name = frame.name || 'Без названия';
    const row = node('li', name + ' · ' + frame.width + ' × ' + frame.height);
    if (exportMode.value !== 'one') {
      for (const delta of [-1, 1]) {
        const button = node('button', delta < 0 ? '↑' : '↓');
        const target = index + delta;
        button.type = 'button';
        button.disabled = Boolean(current) || target < 0 || target >= frames.length;
        button.setAttribute('aria-label', name + (delta < 0 ? ' выше' : ' ниже'));
        button.onclick = () => {
          [frames[index], frames[target]] = [frames[target], frames[index]];
          clearDownload();
          showSelection();
          const buttons = display.children[target]?.querySelectorAll('button');
          const preferred = buttons?.[delta < 0 ? 0 : 1];
          const alternate = buttons?.[delta < 0 ? 1 : 0];
          (preferred?.disabled ? alternate : preferred)?.focus();
        };
        row.append(button);
      }
    }
    display.append(row);
  }
  controls();
}

function selectionStatus() {
  const count = selectedFrames?.length ?? 0;
  return count ? 'Выбрано фреймов: ' + count + '.' : 'Выберите фреймы для экспорта.';
}

function setSelection(frames: typeof selectedFrames) {
  const last = exportFrame.value;
  selectedFrames = frames;
  exportFrame.replaceChildren(...(frames ?? []).map(({ id, name }) => {
    const option = node('option', name || 'Без названия');
    option.value = id;
    return option;
  }));
  if (frames?.some(frame => frame.id === last)) exportFrame.value = last;
  if ((frames?.length ?? 0) < 2) exportMode.value = 'one';
  showSelection();
}

for (const control of [exportMode, exportFrame, exportSeriesName]) control.addEventListener('change', () => {
  clearDownload();
  showSelection();
});

function controls() {
  const op = current;
  const awaitingDecision = op?.state === 'ready';
  file.disabled = !connected || (!!op && !awaitingDecision);
  const selectionReady = selectedFrames === undefined || selectedFrames.length > 0;
  exportButton.disabled = !connected || !!op || !selectionReady ||
    (exportMode.value === 'documents' && (selectedFrames?.length ?? 0) > 16);
  png.disabled = !connected || !!op || (selectedFrames !== undefined && selectedFrames.length !== 1);
  exportMode.disabled = exportFrame.disabled = exportSeriesName.disabled = !!op;
  if (op) element('exportFrames').querySelectorAll('button').forEach(button => { button.disabled = true; });
  if (probe) probe.disabled = !connected || !!op;
  if (inspect) inspect.disabled = !connected || !!op;
  if (shaBenchmark) shaBenchmark.disabled = !dev || !!op;
  apply.disabled = !awaitingDecision || Boolean(op?.review?.missing.length ||
    (op?.review?.diagnostics.length && !accept.checked));
  cancel.disabled = !op || op.state === 'cancel-pending' || op.state === 'applying';
  cancel.hidden = !op;
  apply.hidden = mode !== 'import';
  exportButton.hidden = mode !== 'export' || Boolean(readyFile);
  png.hidden = mode !== 'export' || Boolean(readyFile);
  for (const tab of modes) element<HTMLButtonElement>('mode-' + tab).disabled = Boolean(op);
  review.hidden = !awaitingDecision;
  download.hidden = mode !== 'export' || !readyFile;
  progress.hidden = !op || awaitingDecision || op.state === 'cancel-pending';
}

const fontLabel = ({ family, style }: Font) => family + ' / ' + style;

function showFontChoices({ select, to }: FaceInput, choices: Font[]) {
  const faces = new Map(choices.map(face => [fontKey(face), face]));
  if (to) faces.set(fontKey(to), to);
  select.replaceChildren(new Option('Выберите начертание', ''),
    ...[...faces.values()].map(face => new Option(fontLabel(face), fontKey(face))));
  select.value = to ? fontKey(to) : '';
}

function renderReview(op: Operation, result: Review) {
  op.review = result;
  op.state = 'ready';
  accept.checked = false;
  element('consent').hidden = !result.diagnostics.length;
  const count = result.summary.documents.reduce((sum, doc) => sum + doc.slides.length, 0);
  element('inventory').textContent = [
    'Документы: ' + result.summary.documents.length, 'Холсты: ' + count,
    'Слои: ' + result.summary.nodes, 'Ресурсы: ' + result.summary.assets,
  ].join(' · ');
  element('canvases').replaceChildren(...result.summary.documents.map(doc => {
    const li = node('li', doc.name);
    const list = node('ul');
    for (const slide of doc.slides) list.append(node('li', slide.name + ' · ' + slide.width + ' × ' + slide.height));
    li.append(list);
    return li;
  }));
  op.faces.clear();
  const replacements = [...result.substitutions, ...result.missing.map(({ face }) => ({ from: face, to: undefined }))];
  const fonts = node('details');
  fonts.open = Boolean(result.missing.length);
  fonts.append(node('summary', 'Изменить подстановки шрифтов'));
  for (const { from, to } of replacements) {
    const search = node('input'), select = node('select');
    const input = { from, to, search, select };
    op.faces.set(fontKey(from), input);
    search.type = 'search';
    search.maxLength = 100;
    search.placeholder = 'Семейство или начертание';
    search.setAttribute('aria-label', 'Поиск замены для ' + fontLabel(from));
    search.addEventListener('input', () => {
      if (op.state === 'ready') send(op, { kind: 'font-search', from, query: search.value });
    });
    select.addEventListener('change', () => {
      if (!select.value || op.state !== 'ready') return;
      const [family, style] = JSON.parse(select.value) as [string, string];
      input.to = { family, style };
      const mappings = [...op.faces.values()].flatMap(({ from, to }) => to ? [{ from, to }] : []);
      op.state = 'preflight';
      send(op, { kind: 'map', mappings });
      watchdog(op, PREFLIGHT_MS);
      controls();
    });
    showFontChoices(input, []);
    const label = node('label', fontLabel(from));
    label.append(select);
    const row = node('fieldset');
    row.append(search, label);
    fonts.append(row);
  }
  element('fonts').replaceChildren(...(replacements.length ? [fonts] : []));
  showDiagnostics(result.diagnostics);
  setStatus(result.missing.length ? 'Укажите замену для каждого недоступного начертания.' : 'Проверка завершена. Подтвердите импорт.');
  controls();
}

function hashReport(label: string, hashes: HashSample[]) {
  const sums = hashes.reduce((sum, { calls, bytes, ms, repeats }) =>
    ({ calls: sum.calls + calls, bytes: sum.bytes + bytes, ms: sum.ms + ms, repeats: sum.repeats + repeats }),
    { calls: 0, bytes: 0, ms: 0, repeats: 0 });
  return [
    `${label} SHA-256 | вызовов ${sums.calls} | байт ${sums.bytes} | мс ${sums.ms} | повторов по digest ${sums.repeats}`,
    ...hashes.map(({ purpose, calls, bytes, ms, repeats }) => `  ${purpose} | ${calls} выз. | ${bytes} Б | ${ms} мс | ${repeats} повт.`),
  ];
}

function report(op: Operation, metrics: Metric[], bytes?: number, hostHashes?: HashSample[]) {
  if (!dev) return '';
  const elapsed = Math.max(0, performance.now() - op.started);
  const totals = metrics.map(metric => metric.name + ' ' + metric.value);
  if (op.browserDecodeMs !== undefined) totals.push('browser-decode-ms ' + op.browserDecodeMs);
  if (op.browserPixelMs) totals.push('browser-pixel-ms ' + op.browserPixelMs);
  if (bytes !== undefined) totals.push('Байты в каждом направлении ' + bytes, 'Порции всего ' + op.chunks,
    'Сообщения всего ' + (op.inSeq + op.outSeq), 'Время мс ' + Math.round(elapsed),
    'SHA-256 ' + op.received?.sha);
  if (bytes !== undefined && op.probe) {
    const { chunk, prepare, hash, copy, ack, upload, download } = op.probe;
    totals.push('chunk-bytes ' + chunk, 'ui-prepare-ms ' + prepare.toFixed(2), 'ui-hash-ms ' + hash.toFixed(2),
      'ui-copy-ms ' + copy.toFixed(2), 'upload-ack-wait-ms ' + ack.toFixed(2),
      'upload-ms ' + upload.toFixed(2), 'download-ms ' + download.toFixed(2));
  }
  if (bytes !== undefined) {
    const mib = bytes / 1024 ** 2;
    const baseline = op.probe?.chunk === CHUNK ? f61EchoMs.get(mib) : undefined;
    totals.push('Полная скорость в обе стороны ' + (2 * mib * 1000 / Math.max(1, elapsed)).toFixed(2) + ' МиБ/с',
      'Целостность · SHA-256 совпал в обоих направлениях');
    if (baseline) totals.push(`F6.1 Desktop · ${baseline} мс (исторический замер)`);
  }
  if (hostHashes) totals.push(...hashReport('Host', hostHashes));
  if (op.hashStats) totals.push(...hashReport('UI', op.hashStats.snapshot()));
  if (op.hashStats) totals.push('ui-operation-ms ' + Math.round(elapsed));
  const result = totals.join('\n');
  element('report').textContent = result;
  return result;
}

function renderPerformanceReport() {
  if (!shaReport || !shaCopy) return;
  const content = [benchmarkReport, ...exchangeReports.values()].filter(Boolean).join('\n\n');
  shaReport.value = content;
  shaReport.hidden = shaCopy.hidden = !content;
  shaCopy.textContent = 'Скопировать отчёт';
}

function exchangeResult(op: Operation, metrics: Metric[], hashes: HashSample[] | undefined, outcome: string) {
  const details = report(op, metrics, undefined, hashes);
  if (!op.hashStats) return;
  const label = op.scope === 'import' ? 'Импорт' : op.scope === 'png' ? 'Экспорт PNG' : 'Диагностический экспорт .kartofx';
  exchangeReports.set(op.scope, `${label}${op.fileName ? ' · ' + op.fileName : ''} · ${outcome}\n${details}`);
  renderPerformanceReport();
}

function clearDownload() {
  readyFile = undefined;
  download.hidden = true;
}

function terminal(op: Operation, message: string, diagnostics: Diagnostic[] = [], error = false) {
  if (!isActive(op)) return;
  window.clearTimeout(op.timer);
  op.signal.abort();
  current = undefined;
  if (error) clearDownload();
  showSelection();
  setStatus(message, error);
  showDiagnostics(diagnostics);
  controls();
  if (op.benchmarkStep && performanceRun) {
    if (op.benchmarkResult) {
      performanceRun.reports.push(op.benchmarkResult);
      advanceBenchmark();
    } else {
      performanceRun.reports.push(op.benchmarkStep + ' · ' + message);
      finishBenchmark(message, error);
    }
    return;
  }
  const next = queued;
  queued = undefined;
  if (next) void read(next);
}

function begin(scope: Operation['scope'], state: State) {
  clearDownload();
  showDiagnostics([]);
  if (dev) element('report').textContent = '';
  progress.removeAttribute('value');
  const op: Operation = {
    id: ++request, inSeq: 0, outSeq: 0, state, scope, signal: new AbortController(), expectedOffset: 0,
    faces: new Map(), started: performance.now(), chunks: 0, browserPixelMs: 0,
  };
  if (dev && (scope === 'import' || scope === 'kartofx' || scope === 'png')) op.hashStats = new Sha256Stats();
  current = op;
  controls();
  return op;
}

function watchdog(op: Operation, delay: number) {
  window.clearTimeout(op.timer);
  op.timer = window.setTimeout(() => {
    if (!isActive(op)) return;
    if (op.state === 'reading') {
      terminal(op, 'Истекло время чтения или декодирования.', [], true);
    } else if (op.state === 'applying' || op.state === 'cancel-pending') {
      setStatus('Figma не подтвердила завершение. Закройте плагин и проверьте состояние документа.', true);
    } else requestCancel(op);
  }, delay);
}

function send(op: Operation, body: CommandBody) {
  const message = { ...body, request: op.id, v: VERSION, session, seq: op.outSeq++ };
  if (message.kind === 'start' && message.probeChunk === undefined) delete (message as Partial<typeof message>).probeChunk;
  parent.postMessage({ pluginMessage: message }, '*');
}

function requestCancel(op: Operation) {
  clearDownload();
  if (op.state === 'reading') {
    terminal(op, 'Операция отменена.');
    return;
  }
  if (op.state === 'applying' || op.state === 'cancel-pending') return;
  op.state = 'cancel-pending';
  op.upload = undefined;
  op.received = undefined;
  op.result = undefined;
  send(op, { kind: 'cancel' });
  setStatus('Ожидание подтверждения отмены…');
  watchdog(op, __F2_DEV__ && op.scope === 'benchmark' ? PREFLIGHT_MS : IDLE_MS);
  controls();
}

function upload(op: Operation, bytes: Uint8Array, action: 'probe' | 'import') {
  op.upload = bytes;
  op.state = 'sending';
  op.expectedOffset = 0;
  setStatus('Передача пакета в Figma…');
  const start = op.probe ? performance.now() : 0;
  const sha = sha256Hex(bytes, op.hashStats, 'transport-send');
  if (op.probe) {
    op.probe.hash += performance.now() - start;
    op.probe.waitingSince = op.probe.roundTripSince = performance.now();
  }
  send(op, { kind: 'start', action, sha, size: bytes.length, probeChunk: op.probe?.chunk === CHUNK ? undefined : op.probe?.chunk });
  watchdog(op, IDLE_MS);
  controls();
}

async function read(picked: File) {
  if (current?.state === 'ready') {
    queued = picked;
    requestCancel(current);
    return;
  }
  if (!connected || current) return;
  const op = begin('import', 'reading');
  op.fileName = picked.name;
  setStatus('Чтение пакета…');
  watchdog(op, PREFLIGHT_MS);
  try {
    if (!picked.size || picked.size > MAX_BYTES) throw new GateError('transport.size');
    const bytes = new Uint8Array(await picked.arrayBuffer());
    if (!isActive(op)) return;
    if (bytes.length !== picked.size) throw new GateError('transport.size');
    const decodeStarted = performance.now();
    const packet = decodeExchange(bytes, { limits: LIMITS, hashStats: op.hashStats }).value;
    if (op.hashStats) op.browserDecodeMs = Math.round(performance.now() - decodeStarted);
    const time = performance.now();
    const assets = packet.assets as Asset[];
    for (const [i, asset] of assets.entries()) {
      if (!isActive(op)) return;
      setStatus('Декодирование пикселей ' + (i + 1) + ' / ' + assets.length + '…');
      progress.max = assets.length;
      progress.value = i;
      try { await decodeBrowserRaster(asset, op.signal.signal); }
      catch (error) { throw new GateError(asDiagnostic(error, 'image.pixels').code, '/assets/' + i); }
    }
    if (!isActive(op)) return;
    op.browserPixelMs = assets.length ? Math.round(performance.now() - time) : 0;
    upload(op, bytes, 'import');
  } catch (error) {
    const diagnostic = asDiagnostic(error, 'file.read');
    exchangeResult(op, [], undefined, diagnostic.code);
    terminal(op, explanations[diagnostic.code] ?? 'Пакет отклонён.', [diagnostic], true);
  }
}

const phaseText = { preflight: 'Проверка пакета в Figma', pixels: 'Проверка растров', images: 'Проверка ресурсов Figma',
  fonts: 'Проверка шрифтов', applying: 'Создание слоёв', exporting: 'Чтение выбранных фреймов' } as const;

function receive(message: Event) {
  if (message.session !== session) return;
  if (!connected && (message.kind === 'welcome' || message.kind === 'build-mismatch') &&
      message.request === 0 && message.seq === 0) {
    mainBuild = message.build;
    if (message.kind === 'build-mismatch' || !sameBuild(build, mainBuild)) {
      buildMismatch = true;
      setStatus('Версии main.js и ui.html различаются. Установите оба файла из одной сборки и откройте плагин заново.', true);
      return;
    }
    connected = true;
    dev = message.dev && Boolean(probe);
    if (dev) element('dev').hidden = false;
    setStatus('Готово к работе.');
    setSelection(message.frames);
    return;
  }
  if (message.kind === 'context' && message.request === 0 && message.seq === 0) {
    clearDownload();
    setSelection(message.frames);
    if (!current && mode === 'export') setStatus(selectionStatus());
    return;
  }
  const op = current;
  if (!op || message.request !== op.id || op.state === 'reading' || message.seq < op.inSeq) return;
  if (message.seq !== op.inSeq && !(op.state === 'cancel-pending' && message.kind === 'error')) {
    requestCancel(op);
    return;
  }
  op.inSeq++;
  if (message.kind === 'error') {
    const code = message.diagnostics[0]?.code;
    exchangeResult(op, message.metrics, message.hashes, code ?? 'Ошибка');
    const cancelled = code === 'operation.cancelled';
    terminal(op, explanations[code] ?? 'Операция завершилась ошибкой.', message.diagnostics, !cancelled);
    return;
  }
  if (op.state === 'cancel-pending') {
    // A terminal success can already be in flight when the UI sends cancel.
    if (message.kind === 'done' || message.kind === 'inspection' || message.kind === 'sha-benchmark-result') {
      terminal(op, 'Операция отменена.');
    }
    return;
  }
  if (__F2_DEV__ && message.kind === 'sha-benchmark-progress' && dev && op.state === 'benchmarking' && message.done <= message.total) {
    progress.max = message.total;
    progress.value = message.done;
    setStatus('Сравнение SHA‑256 в основном контексте… ' + message.done + ' / ' + message.total);
  } else if (__F2_DEV__ && message.kind === 'sha-benchmark-result' && dev && op.state === 'benchmarking') {
    op.benchmarkResult = message.report;
    terminal(op, 'Сравнение SHA‑256 завершено.');
  } else if (message.kind === 'inspection' && dev && op.scope === 'inspect' && op.state === 'exporting') {
    element('report').textContent = message.report;
    terminal(op, 'Диагностика текстового слоя готова.');
  } else if (message.kind === 'ack' && op.state === 'sending' && op.upload && message.offset === op.expectedOffset) {
    const bytes = op.upload;
    if (op.probe) op.probe.ack += performance.now() - op.probe.waitingSince;
    progress.max = bytes.length;
    progress.value = message.offset;
    if (message.offset === bytes.length) {
      op.upload = undefined;
      if (op.probe) op.probe.upload = performance.now() - op.probe.roundTripSince;
      op.state = op.scope === 'import' ? 'preflight' : 'exporting';
      send(op, { kind: 'finish' });
      watchdog(op, PREFLIGHT_MS);
    } else {
      const start = op.probe ? performance.now() : 0;
      const bytesPart = nextChunk(bytes, message.offset, op.probe?.chunk);
      if (op.probe) {
        op.probe.waitingSince = performance.now();
        op.probe.copy += op.probe.waitingSince - start;
      }
      op.expectedOffset += bytesPart.length;
      op.chunks++;
      send(op, { kind: op.probe && op.probe.chunk !== CHUNK ? 'probe-chunk' : 'chunk', offset: message.offset, bytes: bytesPart });
      watchdog(op, IDLE_MS);
    }
  } else if (message.kind === 'progress' && ((op.state === 'preflight' &&
    ['preflight', 'pixels', 'images', 'fonts'].includes(message.phase)) ||
    op.state === 'exporting' && message.phase === 'exporting' || op.state === 'applying' && message.phase === 'applying')) {
    if (message.total) {
      progress.max = message.total;
      progress.value = message.done;
    }
    setStatus(phaseText[message.phase] + '…');
  } else if (message.kind === 'review' && op.state === 'preflight' && op.scope === 'import' &&
    message.revision === (op.review?.revision ?? 0) + 1) {
    window.clearTimeout(op.timer);
    report(op, message.metrics, undefined, message.hashes);
    renderReview(op, message);
  } else if (message.kind === 'font-choices' && op.state === 'ready') {
    const input = op.faces.get(fontKey(message.from));
    if (input?.search.value === message.query) showFontChoices(input, message.choices);
  } else if (message.kind === 'download' && op.state === 'exporting' && op.scope === message.format &&
    (message.format !== 'png' || message.size <= PNG_BYTES)) {
    op.received = new Transfer(message.size, message.sha, op.probe?.chunk);
    if (op.probe) op.probe.roundTripSince = performance.now();
    op.format = message.format;
    op.state = 'downloading';
    setStatus('Получение файла…');
    send(op, { kind: 'pull', offset: 0 });
    watchdog(op, IDLE_MS);
  } else if ((message.kind === 'data' && (!op.probe || op.probe.chunk === CHUNK) ||
    message.kind === 'probe-data' && op.probe && op.probe.chunk !== CHUNK) && op.state === 'downloading' && op.received) {
    const transfer = op.received;
    const start = op.probe ? performance.now() : 0;
    transfer.append(message.offset, message.bytes);
    if (op.probe) op.probe.copy += performance.now() - start;
    op.chunks++;
    progress.max = transfer.bytes.length;
    progress.value = transfer.offset;
    if (transfer.offset === transfer.bytes.length) {
      const start = op.probe ? performance.now() : 0;
      op.result = transfer.finish(op.hashStats);
      if (op.probe) {
        op.probe.hash += performance.now() - start;
        op.probe.download = performance.now() - op.probe.roundTripSince;
      }
      send(op, { kind: 'received', sha: transfer.sha });
    } else send(op, { kind: 'pull', offset: transfer.offset });
    watchdog(op, IDLE_MS);
  } else if (message.kind === 'done' && op.state === 'applying') {
    exchangeResult(op, message.metrics, message.hashes, 'PASS');
    terminal(op, 'Создано фреймов: ' + message.count + '.', message.diagnostics);
  } else if (message.kind === 'done' && op.state === 'downloading' && op.result) {
    if (op.format === 'probe') {
      const echo = report(op, message.metrics, op.result.length);
      if (op.benchmarkStep) op.benchmarkResult = op.benchmarkStep + '\n' + echo;
      terminal(op, 'Передача проверена в обоих направлениях.');
    } else {
      exchangeResult(op, message.metrics, message.hashes, 'PASS');
      readyFile = { blob: new Blob([op.result], { type: op.format === 'png' ? 'image/png' : 'application/zip' }),
        name: op.format === 'png' ? 'figma-diagnostic.png' : 'figma.kartofx' };
      download.textContent = 'Скачать ' + (op.format === 'png' ? 'PNG' : '.kartofx');
      terminal(op, 'Файл готов к скачиванию.', message.diagnostics);
      download.focus();
    }
  } else requestCancel(op);
}

window.addEventListener('message', evt => {
  // Desktop supplies pluginMessage without guaranteeing event.source === parent.
  const message: unknown = evt.data?.pluginMessage;
  if (!event(message)) return;
  try { receive(message); }
  catch (error) {
    if (current) {
      showDiagnostics([asDiagnostic(error, 'transport.sequence')]);
      requestCancel(current);
    }
  }
});

file.addEventListener('change', () => {
  const picked = file.files?.[0];
  file.value = '';
  if (picked) void read(picked);
});
const picker = element('picker');
picker.addEventListener('dragover', e => {
  e.preventDefault();
  if (!file.disabled) picker.classList.add('over');
});
picker.addEventListener('dragleave', () => picker.classList.remove('over'));
picker.addEventListener('drop', e => {
  e.preventDefault();
  picker.classList.remove('over');
  const files = e.dataTransfer?.files;
  if (!file.disabled && files?.length === 1) void read(files[0]);
});
accept.addEventListener('change', controls);
apply.addEventListener('click', () => {
  const op = current;
  if (apply.disabled || op?.state !== 'ready' || !op.review) return;
  const fault = dev ? element<HTMLSelectElement>('fault').value as Fault : '';
  op.state = 'applying';
  send(op, { kind: 'apply', fault, revision: op.review.revision, acceptWarnings: accept.checked });
  setStatus('Создание фреймов…');
  watchdog(op, PREFLIGHT_MS);
  controls();
});
cancel.addEventListener('click', () => { if (current) requestCancel(current); });
function startExport(format: 'kartofx' | 'png') {
  if (current || !connected) return;
  const op = begin(format, 'exporting');
  const series = format === 'kartofx' && exportMode.value === 'series';
  send(op, { kind: 'export', format,
    frameIds: format === 'kartofx' && selectedFrames ? exportFrames().map(frame => frame.id) : undefined,
    series: format === 'kartofx' ? series : undefined,
    name: series ? exportSeriesName.value.trim() || undefined : undefined,
  });
  watchdog(op, PREFLIGHT_MS);
}
exportButton.addEventListener('click', () => startExport('kartofx'));
png.addEventListener('click', () => startExport('png'));
download.addEventListener('click', () => {
  if (!readyFile) return;
  const url = URL.createObjectURL(readyFile.blob);
  const a = node('a');
  a.href = url;
  a.download = readyFile.name;
  document.body.append(a);
  a.click();
  a.remove();
  clearDownload();
  controls();
  exportButton.focus();
  setStatus('Скачивание началось.');
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
});
inspect?.addEventListener('click', () => {
  if (current || !connected || !dev) return;
  const op = begin('inspect', 'exporting');
  send(op, { kind: 'inspect' });
  watchdog(op, PREFLIGHT_MS);
});

if (__F2_DEV__ && shaBenchmark && shaReport && shaCopy) {
  shaBenchmark.addEventListener('click', () => {
    if (current || !dev) return;
    const short = element<HTMLSelectElement>('performance-mode').value === 'short';
    const sizes = short ? SHA_BENCHMARK_SIZES.slice(0, 1) : SHA_BENCHMARK_SIZES;
    performanceRun = {
      steps: [...sizes.map(size => ({ kind: 'sha' as const, size })), ...sizes.map(size => ({ kind: 'echo' as const, size }))],
      reports: ['F6.3 · Benchmark плагина Figma · ' + (short ? 'короткий' : 'полный')],
    };
    benchmarkReport = '';
    renderPerformanceReport();
    advanceBenchmark();
  });
  shaCopy.addEventListener('click', async () => {
    const report = shaReport.value;
    try {
      await navigator.clipboard.writeText(report);
    } catch {
      if (shaReport.value !== report) return;
      shaReport.focus();
      shaReport.select();
      if (!document.execCommand('copy')) {
        shaCopy.textContent = 'Нажмите Ctrl+C или ⌘C';
        return;
      }
    }
    if (shaReport.value === report) shaCopy.textContent = 'Скопировано';
  });
}

function startEcho(size: number, chunk: ChunkSize, benchmarkStep?: string) {
  const op = begin('probe', 'reading');
  op.benchmarkStep = benchmarkStep;
  const bytes = new Uint8Array(size);
  for (let at = 0; at < bytes.length; at += 65536) crypto.getRandomValues(bytes.subarray(at, at + 65536));
  op.probe = { chunk, prepare: performance.now() - op.started, hash: 0, copy: 0, ack: 0, upload: 0, download: 0,
    waitingSince: 0, roundTripSince: 0 };
  upload(op, bytes, 'probe');
}

function finishBenchmark(status: string, error = false) {
  if (!performanceRun) return;
  benchmarkReport = performanceRun.reports.join('\n\n');
  performanceRun = undefined;
  renderPerformanceReport();
  setStatus(status, error);
}

function advanceBenchmark() {
  const step = performanceRun?.steps.shift();
  if (!step) {
    finishBenchmark('Benchmark завершён.');
    return;
  }
  const size = step.size / 1024 ** 2 + ' МиБ';
  if (step.kind === 'echo') {
    startEcho(step.size, CHUNK, 'Echo · ' + size + ' · 128 КиБ');
  } else {
    const op = begin('benchmark', 'benchmarking');
    op.benchmarkStep = 'SHA-256 · ' + size;
    setStatus('Подготовка сравнения SHA‑256 · ' + size + '…');
    send(op, { kind: 'sha-benchmark', size: step.size });
    watchdog(op, SHA_BENCHMARK_TIMEOUT_MS + IDLE_MS);
  }
}

probe?.addEventListener('click', () => {
  if (current || !connected || !dev) return;
  const size = Number(element<HTMLSelectElement>('size').value) * 1024 ** 2;
  if (!PROBE_SIZES.includes(size)) return;
  const chunk = PROBE_CHUNKS.find(bytes => bytes === Number(element<HTMLSelectElement>('chunk').value) * 1024);
  if (chunk) startEcho(size, chunk);
});

parent.postMessage({ pluginMessage: { v: VERSION, session, request: 0, seq: 0, kind: 'hello', build } }, '*');
window.setTimeout(() => { if (!connected && !buildMismatch) setStatus('Figma не ответила. Проверьте, что main.js и ui.html взяты из одной сборки, и откройте плагин заново.', true); }, IDLE_MS);
