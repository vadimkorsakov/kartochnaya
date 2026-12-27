import { installWindowResize } from './window-resize-ui.ts';
import { initBatchUi } from './batch-ui.ts';
import { WINDOW_PRESETS } from './window-size.ts';
import { exchangeDownloadName } from '../../../src/core/download-name.mjs';
import { describeExchangeDiagnostic, exchangeDiagnosticLevel } from '../../../src/exchange/adapters/kartochnaya-diagnostics.mjs';
import { pluginBuildInfo, sameBuild, type BuildInfo } from './build-info.ts';
import { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { decodeBrowserRaster, normalizeBrowserRaster } from './browser-raster.ts';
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
const diagnosticLog = new Map<string, Diagnostic[]>();
const buildType = build.type === 'qa' ? 'QA' : 'Production';
element('build-info').textContent = `v${build.version} · ${build.sha} · ${buildType}`;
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
const inspectLayerBtn = __F2_DEV__ ? document.querySelector<HTMLButtonElement>('#inspect-layer') : null;
const layerReport = __F2_DEV__ ? document.querySelector<HTMLTextAreaElement>('#layer-report') : null;
const layerCopy = __F2_DEV__ ? document.querySelector<HTMLButtonElement>('#layer-copy') : null;
const shaBenchmark = __F2_DEV__ ? element<HTMLButtonElement>('sha-benchmark') : null;
const shaReport = __F2_DEV__ ? element<HTMLTextAreaElement>('sha-report') : null;
const shaCopy = __F2_DEV__ ? element<HTMLButtonElement>('sha-copy') : null;
const status = element('status');
const progress = element<HTMLProgressElement>('progress');
const review = element('review');
const toolsToggle = element('tools-toggle');
const batchToggle = element('batch-toggle');
const batchPanel = element('batch-panel');
const toolsPanel = element('tools-panel');
let activeView: 'workspace' | 'batch' | 'tools' = 'workspace';
function setView(view: 'workspace' | 'batch' | 'tools') {
  activeView = view;
  element('workspace').hidden = view !== 'workspace';
  batchPanel.hidden = view !== 'batch';
  toolsPanel.hidden = view !== 'tools';
  toolsToggle.setAttribute('aria-expanded', String(view === 'tools'));
  batchToggle.setAttribute('aria-expanded', String(view === 'batch'));
  const label = view === 'tools' ? 'Вернуться к обмену' : 'Техническая диагностика';
  toolsToggle.title = label;
  toolsToggle.setAttribute('aria-label', label);
}
toolsToggle.addEventListener('click', () => setView(activeView === 'tools' ? 'workspace' : 'tools'));
batchToggle.addEventListener('click', () => setView(activeView === 'batch' ? 'workspace' : 'batch'));
element('copy-sha').addEventListener('click', async () => {
  const details = element<HTMLTextAreaElement>('build-details');
  details.value = build.sha;
  try {
    await navigator.clipboard.writeText(build.sha);
    element('build-message').textContent = 'SHA скопирован.';
    element('build-message').hidden = false;
  } catch {
    details.hidden = false;
    details.focus();
    details.select();
  }
});
const session = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const windowPreset = element<HTMLSelectElement>('window-preset');
const acknowledgeWindowSize = installWindowResize(element<HTMLButtonElement>('resize-grip'), (size, seq, done) => {
  parent.postMessage({ pluginMessage: { v: VERSION, session, request: 0, seq, kind: 'resize-window', ...size, done } }, '*');
});
windowPreset.addEventListener('change', () => {
  const size = WINDOW_PRESETS.find(preset => preset.id === windowPreset.value);
  if (!connected || !size) return;
  parent.postMessage({ pluginMessage: { v: VERSION, session, request: 0, seq: 0, kind: 'resize', preset: size.id } }, '*');
});

type Format = 'kartofx' | 'png' | 'probe';
type State = 'reading' | 'sending' | 'preflight' | 'ready' | 'applying' | 'exporting' | 'downloading' | 'cancel-pending' | 'benchmarking';
type Review = Extract<Event, { kind: 'review' }>;
type FaceInput = { from: Font; to?: Font; search: HTMLInputElement; select: HTMLSelectElement };
type Operation = {
  id: number; inSeq: number; outSeq: number; state: State; scope: 'import' | 'inspect' | 'inspect-layer' | 'benchmark' | Format; signal: AbortController;
  raster?: { offer: Extract<Event, { kind: 'raster-offer' }>; input?: Transfer;
    output?: Uint8Array; sent: number };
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
let batchActive = false, batchProgressVisible = false;
let queued: File | undefined;
const isActive = (op: Operation) => current === op;
let readyFile: { blob: Blob; name: string } | undefined;

const batchUi = initBatchUi({
  isConnected: () => connected,
  isSingleOpActive: () => Boolean(current),
  setBatchActive: active => {
    batchActive = active;
    if (!active) batchProgressVisible = false;
    controls();
  },
  newRequestId: () => ++request,
  sendMessage: (reqId, seq, body) => {
    parent.postMessage({ pluginMessage: { ...body, request: reqId, v: VERSION, session, seq } }, '*');
  },
  setStatus: (text, error) => setStatus(text, error),
  setProgress: (value, max) => {
    if (value === null) {
      batchProgressVisible = false;
      progress.hidden = true;
      progress.removeAttribute('value');
    } else {
      batchProgressVisible = true;
      progress.hidden = false;
      if (max !== undefined) progress.max = max;
      progress.value = value;
    }
  },
  getFault: () => (dev ? (element<HTMLSelectElement>('fault').value as Fault) : ''),
});

const explanations: Record<string, string> = {
  'export.frame-clip-projection': 'Вложенная или скруглённая обрезка отключится. Закрытые ей части слоёв могут стать видимыми.',
  'export.canvas-overflow': 'Слои за краем холста сохранятся целиком. КАРТОЧНАЯ скрывает части за границей холста.',
  'export.canvas-rounded': 'Размер холста округлён до целого пикселя. Геометрия дочерних слоёв сохранена.',
  'export.canvas-size': 'Выберите холст размером от 1 до 5000 пикселей по каждой стороне.',
  'export.canvas-hidden': 'Слои скрытого фрейма помещены в скрытую группу.',
  'export.layout-snapshot': 'Позиции и размеры сохранены. Автокомпоновка Figma после переноса не пересчитывается.',
  'export.component-copy': 'Слои останутся редактируемыми. Связь с главным компонентом, свойства и варианты не перенесутся.',
  'export.frame-corners': 'Разные радиусы сведены к единому радиусу. Сглаживание углов Figma не перенесётся.',
  'export.group-opacity': 'Общая непрозрачность группы или фрейма меняет пересечения слоёв. Задайте 100% на контейнере.',
  'export.empty-group': 'В группе нет слоёв. Удалите пустую группу или добавьте в неё слой.',
  'export.mask': 'У слоя включён режим маски. Отключите маску или выберите другой фрейм.',
  'export.blend': 'Режим смешивания не поддерживается. Установите Normal или Pass through.',
  'export.container-effects': 'Эффекты контейнера не переносятся. Уберите эффект с контейнера или задайте его на поддерживаемой фигуре.',
  'export.affine': 'Преобразование слоя содержит наклон или масштаб. Зафиксируйте геометрию в Figma.',
  'export.font-family-missing': 'Семейство недоступно в текущей Figma. Текст сохранится. При импорте может потребоваться подстановка.',
  'export.font-style-missing': 'Начертание недоступно в текущей Figma. Текст сохранится. При импорте может потребоваться подстановка.',
  'transport.profile': 'Этот профиль транспорта доступен только для теста передачи.',
  'transport.size': 'Файл превышает лимит 24 МиБ или пуст.',
  'transport.sequence': 'Порядок передачи нарушен.',
  'transport.hash': 'Контрольные суммы переданных байтов различаются.',
  'transport.incomplete': 'Получена только часть файла.',
  'image.pixels': 'Не удалось полностью декодировать пиксели.',
  'image.inflate-size': 'Распакованный растр превышает заявленный размер.',
  'image.exif': 'Ориентацию EXIF не удалось безопасно прочитать или применить.',
  'export.image-normalized': 'Растровый ресурс приведён к PNG с исходными размерами. Цвета преобразованы в sRGB, видимая ориентация сохранена, исходные метаданные не перенесены.',
  'image.codec-unsupported': 'Формат ресурса не удалось безопасно проверить.',
  'image.webp-animation': 'Анимированный WebP нельзя переносить как статичное изображение.',
  'image.gif-animation': 'Анимированный GIF нельзя переносить как статичное изображение.',
  'export.more-errors': 'Есть дополнительные несовместимости. Проверьте меньше фреймов за один экспорт.',
  'image.transcode-result': 'Преобразование растрового ресурса в PNG не завершилось.',
  'export.asset-budget': 'Растровые ресурсы превышают допустимый размер или бюджет пикселей.',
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
  'export.raster-fallback': 'Неподдерживаемый слой экспортирован как локальный растр (PNG) для сохранения внешнего вида.',
  'export.fallback-budget': 'Слишком много слоёв требуют локальной растеризации (лимит 128). Разделите экспорт на меньшие части или упростите макет.',
  'export.hidden-layer': 'Внутри контейнера есть скрытый слой. Удалите его или покажите перед экспортом.',
  'export.stale-state': 'Содержимое слоя изменилось во время экспорта. Повторите экспорт.',
  'export.internal-placeholder': 'Внутренняя ошибка сборки локального растра при экспорте. Повторите экспорт.',
  'limit.exceeded': 'Пакет превышает один из лимитов обмена.',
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
  'export.font-axes': 'Точные значения осей не перенесутся. Текст останется редактируемым в указанном именованном начертании.',
  'export.font-axes-unverified': 'Figma не предоставила эталонные значения осей. Сохранено именованное начертание. Метрики и вид текста могут отличаться.',
  'dev.text-selection': 'Выберите один текстовый слой внутри тестовой карточки.',
  'dev.text-report-size': 'Отчёт выбранного слоя превышает диагностический лимит.',
  ...(__F2_DEV__ && {
    'dev.layer-selection': 'Выберите ровно один слой в Figma для диагностики.',
    'dev.sha256-mismatch': 'Реализации SHA‑256 вернули разные хеши. Сравнение остановлено.',
  }),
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

const requiresConfirmation = new Set(['export.frame-clip-projection', 'export.frame-corners', 'export.component-copy', 'export.font-axes']);
const warningEntries = (diagnostics: Diagnostic[]) => diagnostics.some(entry => exchangeDiagnosticLevel({ ...entry, severity:'warning' }) === 'warning');

function unsupportedReason(path: string, detail?: string) {
  const hints: Record<string,string> = {
    textTruncation: 'Включено усечение текста. Отключите усечение в Figma.',
    paragraphSpacing: 'Задан интервал между абзацами. Установите 0.',
    paragraphIndent: 'Задан отступ первой строки. Установите 0.',
    hangingPunctuation: 'Включено оптическое выравнивание пунктуации. Отключите его.',
    hangingList: 'Включен висячий маркер списка. Отключите этот режим.',
    leadingTrim: 'Включена обрезка интерлиньяжа. Установите None.',
    hyperlink: 'У текста есть гиперссылка. Уберите ссылку в копии слоя.',
    openTypeFeatures: 'У диапазона настроены функции OpenType. Установите стандартные настройки.',
    strokes: 'Обводка этого слоя не поддерживается. Уберите обводку или выберите поддерживаемую форму.',
    textCase: 'Этот способ преобразования регистра не поддерживается. Используйте обычный, верхний или нижний регистр.',
    fill: 'Проверьте указанную заливку. Для обычной фигуры оставьте одну поддерживаемую краску.',
    image: 'Настройки фотографической заливки не поддерживаются. Для обычной фигуры используйте FIT, FILL или совместимый CROP.',
    indentation: 'Отступ элемента списка отличается от стандартного.',
  };
  return hints[path.split('/').at(-1) ?? ''] ?? (detail ? 'Ограничение экспорта · ' + detail : explanations['export.unsupported']);
}

function showDiagnostics(diagnostics: Diagnostic[], scope = current?.scope, error = false) {
  const section = scope === 'import' ? 'import' : scope === 'kartofx' || scope === 'png' ? 'export' : 'tools';
  diagnosticLog.set(section, diagnostics);
  element('diagnostics').textContent = [...diagnosticLog.values()].flat()
    .map(({code,path,detail,layerName}) => [code,path,layerName,detail].filter(Boolean).join(' · ')).join('\n');
  if (section === 'tools') return;
  diagnostics = diagnostics.filter(entry => entry.code !== 'operation.cancelled');
  const groups = new Map<string, Diagnostic[]>();
  for (const entry of diagnostics) {
    const group = groups.get(entry.code);
    if (group) group.push(entry);
    else groups.set(entry.code, [entry]);
  }
  element(section + '-diagnostics').replaceChildren(...Array.from(groups, ([code, entries]) => {
    const rows = new Map<string, number>();
    const layers = [...new Set(entries.flatMap(({layerName}) => layerName ? [layerName] : []))];
    for (const {layerName, detail} of entries) {
      const row = [layerName && '«' + layerName + '»', detail].filter(Boolean).join(' · ');
      if (row) rows.set(row, (rows.get(row) ?? 0) + 1);
    }
    if (code === 'font.substituted') {
      const notice = node('div');
      notice.className = 'font-notice';
      notice.append(node('strong', explanations[code]));
      for (const label of rows.keys()) notice.append(node('p', label));
      return notice;
    }
    const details = node('details');
    const info = exchangeDiagnosticLevel({code, severity:error ? 'error' : 'warning'});
    const {path, detail} = entries[0];
    const title = code === 'export.unsupported' ? unsupportedReason(path, detail) :
      explanations[code] ?? describeExchangeDiagnostic({ code, detail });
    const label = info === 'info' ? 'Сведения' : info === 'error' ? 'Ошибка' : 'Предупреждение';
    const layerLabel = layers.length ? '«' + layers[0] + '» · ' : '';
    details.append(node('summary', label + ' · ' + layerLabel + title + (entries.length > 1 ? ' (' + entries.length + ')' : '')));
    if (rows.size) {
      const list = node('ul');
      for (const [object, copies] of rows) list.append(node('li', object + (copies > 1 ? ' × ' + copies : '')));
      details.append(list);
    }
    return details;
  }));

}

const exportMode = element<HTMLSelectElement>('exportMode');
const exportFrame = element<HTMLSelectElement>('exportFrame');
const exportSeriesName = element<HTMLInputElement>('exportSeriesName');
let selectedFrames: { id: string; name: string; width: number; height: number }[] | undefined;
let pendingConsentToken: string | undefined;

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
    if (count > 1 && exportMode.value !== 'one') {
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

function setSelection(frames: typeof selectedFrames) {
  const last = exportFrame.value;
  const currentOrder = selectedFrames?.map(frame => frame.id);
  const sameSelection = Boolean(frames && currentOrder?.length === frames.length && currentOrder.every(id => frames.some(frame => frame.id === id)));
  if (sameSelection && frames && currentOrder)
    selectedFrames = currentOrder.map(id => frames.find(frame => frame.id === id)!);
  else {
    selectedFrames = frames;
    pendingConsentToken = undefined;
    element('export-fallback').hidden = true;
    element('export-fallback-list').replaceChildren();
    element('export-fallback-summary').textContent = '';
  }
  exportFrame.replaceChildren(...(frames ?? []).map(({ id, name }) => {
    const option = node('option', name || 'Без названия');
    option.value = id;
    return option;
  }));
  if (frames?.some(frame => frame.id === last)) exportFrame.value = last;
  showSelection();
}

for (const control of [exportMode, exportFrame, exportSeriesName]) control.addEventListener('change', () => {
  clearDownload();
  showSelection();
});
exportSeriesName.addEventListener('input', () => {
  clearDownload();
  showSelection();
});

function controls() {
  const op = current;
  const awaitingDecision = op?.state === 'ready';
  file.disabled = !connected || batchActive || (!!op && !awaitingDecision);
  const selectionReady = selectedFrames === undefined || selectedFrames.length > 0;
  exportButton.disabled = !connected || batchActive || !!op || !selectionReady ||
    (exportMode.value === 'documents' && (selectedFrames?.length ?? 0) > 16);
  png.disabled = !connected || batchActive || !!op || (selectedFrames !== undefined && selectedFrames.length !== 1);
  exportMode.disabled = exportFrame.disabled = exportSeriesName.disabled = batchActive || !!op;
  element<HTMLButtonElement>('export-fallback-confirm').disabled = !connected || batchActive || !!op || !pendingConsentToken;
  element<HTMLButtonElement>('export-fallback-decline').disabled = batchActive || !!op;
  if (op || batchActive) element('exportFrames').querySelectorAll('button').forEach(button => { button.disabled = true; });
  if (probe) probe.disabled = !connected || batchActive || !!op;
  if (inspect) inspect.disabled = !connected || batchActive || !!op;
  if (inspectLayerBtn) inspectLayerBtn.disabled = !connected || batchActive || !!op;
  if (shaBenchmark) shaBenchmark.disabled = !dev || batchActive || !!op;
  apply.disabled = batchActive || !awaitingDecision || Boolean(op?.review?.missing.length ||
    (op?.review && warningEntries(op.review.diagnostics) && !accept.checked));
  cancel.disabled = !op || op.state === 'cancel-pending' || op.state === 'applying';
  cancel.hidden = !op;
  review.hidden = !awaitingDecision;
  download.hidden = !readyFile;
  download.disabled = batchActive || Boolean(op) || Boolean(element('export-consent').querySelector('input:not(:checked)'));
  progress.hidden = batchProgressVisible ? false : (!op || awaitingDecision || op.state === 'cancel-pending');
  batchUi.renderControls();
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
  element('consent').hidden = !warningEntries(result.diagnostics);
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

const layerTypeNames: Record<string, string> = {
  RECTANGLE: 'прямоугольник', ELLIPSE: 'эллипс', VECTOR: 'вектор', LINE: 'линия',
  POLYGON: 'многоугольник', STAR: 'звезда', BOOLEAN_OPERATION: 'булева форма',
  TEXT: 'текст', GROUP: 'группа', FRAME: 'фрейм', COMPONENT: 'компонент', INSTANCE: 'инстанс',
};

function clearDownload() {
  readyFile = undefined;
  pendingConsentToken = undefined;
  download.hidden = true;
  element('export-consent').hidden = true;
  element('export-consent').replaceChildren();
  element('export-fallback').hidden = true;
  element('export-fallback-list').replaceChildren();
  element('export-fallback-summary').textContent = '';
}

function showFallbackPrompt(candidates: Extract<Event, { kind: 'export-fallback' }>['candidates']) {
  const box = element('export-fallback');
  const summary = element('export-fallback-summary');
  const list = element('export-fallback-list');
  summary.textContent = candidates.length === 1
    ? '1 слой нельзя точно перенести как редактируемый объект. Его можно временно заменить растровой копией (PNG) только на месте этого слоя:'
    : `${candidates.length} сл. нельзя точно перенести как редактируемые объекты. Их можно заменить локальными растровыми копиями (PNG):`;
  list.replaceChildren(...candidates.map(c => {
    const li = node('li');
    const typeLabel = layerTypeNames[c.layerType] ?? c.layerType.toLowerCase();
    const reason = c.code === 'export.unsupported' ? unsupportedReason(c.path, c.detail) : (explanations[c.code] ?? c.code);
    li.append(node('strong', `«${c.layerName}» (${typeLabel})`));
    li.append(' — ' + reason);
    if (c.losesTextEditability) {
      const warn = node('span', ' · утратит редактируемость текста');
      warn.className = 'fallback-loss';
      li.append(warn);
    }
    return li;
  }));
  box.hidden = false;
  element<HTMLButtonElement>('export-fallback-confirm').focus();
}

function terminal(op: Operation, message: string, diagnostics: Diagnostic[] = [], error = false) {
  if (!isActive(op)) return;
  window.clearTimeout(op.timer);
  op.signal.abort();
  current = undefined;
  if (error && (op.scope === 'png' || op.scope === 'kartofx')) clearDownload();
  if (op.scope === 'import' && (error || message === 'Операция отменена.')) element('picked-name').textContent = '';
  showSelection();
  setStatus(message, error);
  showDiagnostics(diagnostics, op.scope, error);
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
  if (scope === 'kartofx' || scope === 'png') clearDownload();
  if (scope === 'import') accept.checked = true;
  showDiagnostics([], scope);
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
  if (op.scope === 'kartofx' || op.scope === 'png') clearDownload();
  if (op.state === 'reading') {
    terminal(op, 'Операция отменена.');
    return;
  }
  if (op.state === 'applying' || op.state === 'cancel-pending') return;
  op.state = 'cancel-pending';
  op.upload = undefined;
  op.received = undefined;
  op.result = undefined;
  op.raster = undefined;
  op.signal.abort();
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
  if (!/\.kartofx$/i.test(picked.name)) { setStatus('Для импорта нужен файл .kartofx.', true); return; }
  const op = begin('import', 'reading');
  op.fileName = picked.name;
  element('picked-name').textContent = picked.name;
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

async function normalizeRaster(op: Operation, raster: NonNullable<Operation['raster']>, input: Transfer) {
  const { width, height, maximum, mime } = raster.offer;
  try {
    const bytes = await normalizeBrowserRaster({ bytes: input.finish(), width, height, mime }, maximum, op.signal.signal);
    if (!isActive(op) || op.raster !== raster) return;
    raster.output = bytes;
    send(op, { kind: 'raster-result', size: bytes.length, sha: sha256Hex(bytes) });
  } catch (error) {
    if (!isActive(op) || op.raster !== raster) return;
    op.raster = undefined;
    send(op, { kind: 'raster-failed', code: asDiagnostic(error, 'image.pixels').code });
  }
}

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
    setStatus('');
    setSelection(message.frames);
    batchUi.renderControls();
    return;
  }
  if (connected && message.kind === 'window-size' && message.request === 0) {
    acknowledgeWindowSize({ width: message.width, height: message.height }, message.seq);
    windowPreset.value = WINDOW_PRESETS.find(size => size.width === message.width && size.height === message.height)?.id ?? '';
    windowPreset.disabled = false;
    return;
  }
  if (message.kind === 'context' && message.request === 0 && message.seq === 0) {
    if (pendingConsentToken) {
      pendingConsentToken = undefined;
      element('export-fallback').hidden = true;
      element('export-fallback-list').replaceChildren();
      element('export-fallback-summary').textContent = '';
    }
    setSelection(message.frames);
    return;
  }
  if (batchUi.handleEvent(message)) return;
  const op = current;
  if (!op || message.request !== op.id || op.state === 'reading' || message.seq < op.inSeq) return;
  if (message.seq !== op.inSeq && !(op.state === 'cancel-pending' && message.kind === 'error')) {
    requestCancel(op);
    return;
  }
  op.inSeq++;
  if (message.kind === 'export-fallback' && op.state === 'exporting' && op.scope === 'kartofx') {
    exchangeResult(op, message.metrics, message.hashes, 'FALLBACK_OFFERED');
    terminal(op, 'Требуется подтверждение локальной растеризации отдельных слоёв.', message.diagnostics, false);
    pendingConsentToken = message.consentToken;
    controls();
    showFallbackPrompt(message.candidates);
    return;
  } else if (message.kind === 'error') {
    const code = message.diagnostics[0]?.code;
    exchangeResult(op, message.metrics, message.hashes, code ?? 'Ошибка');
    const cancelled = code === 'operation.cancelled';
    terminal(op, explanations[code] ?? 'Операция завершилась ошибкой.', message.diagnostics, !cancelled);
    return;
  }
  if (op.state === 'cancel-pending') {
    // A terminal success can already be in flight when the UI sends cancel.
    if (message.kind === 'done' || message.kind === 'export-fallback' || message.kind === 'inspection' ||
        message.kind === 'layer-inspection' || message.kind === 'sha-benchmark-result') {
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
  } else if (__F2_DEV__ && message.kind === 'layer-inspection' && dev && op.scope === 'inspect-layer' && op.state === 'exporting') {
    if (layerReport && layerCopy) {
      layerReport.value = message.report;
      layerReport.hidden = layerCopy.hidden = false;
      layerCopy.textContent = 'Скопировать JSON';
    }
    terminal(op, 'Диагностика выбранного слоя готова.');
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
    if (op.state === 'exporting' && message.phase === 'exporting') watchdog(op, PREFLIGHT_MS);
    setStatus(phaseText[message.phase] + '…');
  } else if (message.kind === 'review' && op.state === 'preflight' && op.scope === 'import' &&
    message.revision === (op.review?.revision ?? 0) + 1) {
    window.clearTimeout(op.timer);
    report(op, message.metrics, undefined, message.hashes);
    renderReview(op, message);
  } else if (message.kind === 'font-choices' && op.state === 'ready') {
    const input = op.faces.get(fontKey(message.from));
    if (input?.search.value === message.query) showFontChoices(input, message.choices);
  } else if (op.state === 'exporting' && op.scope === 'kartofx' && message.kind === 'raster-offer' &&
      !op.raster && message.width * message.height <= LIMITS.imagePixels) {
    op.raster = { offer: message, input: new Transfer(message.size, message.sha), sent: 0 };
    setStatus('Преобразование растрового ресурса…');
    send(op, { kind: 'raster-pull', offset: 0 });
    watchdog(op, PREFLIGHT_MS);
  } else if (op.state === 'exporting' && message.kind === 'raster-data' && op.raster?.input) {
    const raster = op.raster;
    const input = raster.input!;
    input.append(message.offset, message.bytes);
    if (input.offset === input.bytes.length) {
      raster.input = undefined;
      void normalizeRaster(op, raster, input);
    } else send(op, { kind: 'raster-pull', offset: input.offset });
    watchdog(op, PREFLIGHT_MS);
  } else if (op.state === 'exporting' && message.kind === 'raster-ack' && op.raster?.output &&
      message.offset === op.raster.sent) {
    const bytes = nextChunk(op.raster.output, message.offset);
    op.raster.sent += bytes.length;
    if (op.raster.sent === op.raster.output.length) op.raster = undefined;
    send(op, { kind: 'raster-chunk', offset: message.offset, bytes });
    watchdog(op, PREFLIGHT_MS);
  } else if (message.kind === 'download' && op.state === 'exporting' && op.scope === message.format &&
    (message.format !== 'png' || message.size <= PNG_BYTES)) {
    op.received = new Transfer(message.size, message.sha, op.probe?.chunk);
    if (op.probe) op.probe.roundTripSince = performance.now();
    op.format = message.format;
    if (message.fileName) op.fileName = message.fileName;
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
        name: op.fileName ?? exchangeDownloadName('', op.format === 'png' ? 'png' : 'kartofx') };
      reviewExport(message.diagnostics);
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
const workspace = element('workspace');
document.addEventListener('dragover', e => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  if (!batchPanel.hidden && !batchUi.fileInput.disabled) {
    e.dataTransfer.dropEffect = 'copy';
    batchUi.picker.classList.add('over');
    return;
  }
  if (file.disabled || workspace.hidden) return;
  e.dataTransfer.dropEffect = 'copy';
  picker.classList.add('over');
});
document.addEventListener('dragleave', e => {
  if (!e.relatedTarget) {
    picker.classList.remove('over');
    batchUi.picker.classList.remove('over');
  }
});
document.addEventListener('drop', e => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  picker.classList.remove('over');
  batchUi.picker.classList.remove('over');
  const files = e.dataTransfer.files;
  if (files.length !== 1) {
    setStatus(batchPanel.hidden ? 'Перетащите один файл .kartofx за раз.' : 'Перетащите один файл .kartobatch за раз.', true);
    return;
  }
  if (/\.kartobatch$/i.test(files[0].name)) {
    if (batchUi.isBusy() || current || !connected) return;
    setView('batch');
    void batchUi.loadFile(files[0]);
    return;
  }
  if (!batchPanel.hidden) {
    setStatus('Для пакетного импорта нужен файл .kartobatch.', true);
    return;
  }
  if (workspace.hidden) return;
  if (file.disabled) return;
  if (!/\.kartofx$/i.test(files[0].name)) { setStatus('Для импорта нужен файл .kartofx.', true); return; }
  void read(files[0]);
});
function reviewExport(diagnostics: Diagnostic[]) {
  const codeList = [...new Set(diagnostics.filter(entry => requiresConfirmation.has(entry.code)).map(entry => entry.code))];
  const container = element('export-consent');
  container.replaceChildren(...codeList.map(code => {
    const checkbox = node('input');
    checkbox.type = 'checkbox';
    checkbox.addEventListener('change', controls);
    const label = node('label');
    label.append(checkbox, ' Подтверждаю упрощение. ' + explanations[code]);
    const row = node('p');
    row.append(label);
    return row;
  }));
  container.hidden = codeList.length === 0;
}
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
function startExport(format: 'kartofx' | 'png', fallbackConsent?: string) {
  if (current || batchActive || !connected) return;
  const op = begin(format, 'exporting');
  setStatus('Подготовка экспорта…');
  const series = format === 'kartofx' && (selectedFrames?.length ?? 0) > 1 && exportMode.value === 'series';
  send(op, { kind: 'export', format,
    frameIds: format === 'kartofx' && selectedFrames ? exportFrames().map(frame => frame.id) : undefined,
    series: format === 'kartofx' ? series : undefined,
    name: series ? exportSeriesName.value.trim() || undefined : undefined,
    fallbackConsent: format === 'kartofx' ? fallbackConsent : undefined,
  });
  watchdog(op, PREFLIGHT_MS);
}
exportButton.addEventListener('click', () => startExport('kartofx'));
png.addEventListener('click', () => startExport('png'));
element('export-fallback-confirm').addEventListener('click', () => {
  const token = pendingConsentToken;
  if (token) startExport('kartofx', token);
});
element('export-fallback-decline').addEventListener('click', () => {
  clearDownload();
  setStatus('Экспорт отменён. Измените указанные слои в Figma или повторите попытку.');
  controls();
});
download.addEventListener('click', () => {
  if (!readyFile || download.disabled) return;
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
  if (current || batchActive || !connected || !dev) return;
  const op = begin('inspect', 'exporting');
  send(op, { kind: 'inspect' });
  watchdog(op, PREFLIGHT_MS);
});

if (__F2_DEV__ && inspectLayerBtn && layerReport && layerCopy) {
  inspectLayerBtn.addEventListener('click', () => {
    if (current || batchActive || !connected || !dev) return;
    const op = begin('inspect-layer', 'exporting');
    setStatus('Сбор диагностики выбранного слоя…');
    send(op, { kind: 'inspect-layer' });
    watchdog(op, PREFLIGHT_MS);
  });
  layerCopy.addEventListener('click', async () => {
    const report = layerReport.value;
    try {
      await navigator.clipboard.writeText(report);
    } catch {
      if (layerReport.value !== report) return;
      layerReport.focus();
      layerReport.select();
      if (!document.execCommand('copy')) {
        layerCopy.textContent = 'Нажмите Ctrl+C или ⌘C';
        return;
      }
    }
    if (layerReport.value === report) layerCopy.textContent = 'Скопировано';
  });
}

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
