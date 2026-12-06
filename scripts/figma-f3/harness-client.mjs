import { EXCHANGE_LIMITS, ExchangeError } from '../../src/exchange/index.mjs';
import { contextFor, parseJson } from '../../src/exchange/data.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../../src/exchange/adapters/kartochnaya-export.mjs';
import { transcodeWebP, validatePixels } from '../figma-f5a/browser-raster.mjs';

const file = document.querySelector('#file');
const status = document.querySelector('#status');
const chooseCanvas = document.querySelector('#canvas');
const list = document.querySelector('#diagnostics');
const download = document.querySelector('#download');
const cancel = document.querySelector('#cancel');
let revision = 0, snapshot, ready, processing;

const messages = {
  'snapshot.document': 'Нужен JSON отдельной карточки или шаблона КАРТОЧНОЙ.',
  'snapshot.single-canvas': 'В пакет входит один выбранный холст.',
  'layer.unsupported': 'Тип слоя пока не поддерживается.',
  'layer.legacy-ellipse': 'Устаревший тип ellipse неоднозначно рисуется в текущем редакторе.',
  'layer.vector': 'Векторная графика пока не поддерживается.',
  'layer.mask-or-link': 'Слой содержит маску, обтравку или ссылку на контур.',
  'layer.effects': 'Слой содержит эффекты.',
  'layer.blend': 'Режим наложения вне профиля F3.',
  'paint.unsupported': 'Эта заливка вне поддерживаемого профиля.',
  'text.paragraph': 'Параметры абзаца вне профиля Figma.',
  'text.decoration': 'Комбинация или метрики декорации вне профиля Figma.',
  'image.data-url': 'Изображение должно быть встроенным PNG, JPEG или WebP.',
  'image.base64': 'Повреждённые данные изображения.',
  'image.transcoded': 'WebP преобразован в PNG.',
  'image.webp-animation': 'Анимированный WebP вне поддерживаемого профиля.',
  'image.exif': 'Изображение содержит EXIF вне поддерживаемого профиля.',
  'image.jpeg-profile': 'Используйте JPEG baseline с одним проходом или PNG.',
  'paint.opacity-overlap': 'В месте перекрытия заливки и штриха может отличаться композитинг.',
  'group.legacy-label': 'Имя старой группы получено из записи слоя.',
  'group.interleaved': 'Потомки группы перемежаются со слоями вне группы.',
  'group.empty': 'Группа без слоёв не имеет порядка наложения.',
  'group.missing': 'Слой ссылается на отсутствующую группу.',
};

function display(diagnostics) {
  list.replaceChildren(...diagnostics.map(item => {
    const row = document.createElement('li');
    row.textContent = [messages[item.code], item.code, item.path, item.detail].filter(Boolean).join(' · ');
    row.dataset.code = item.code;
    return row;
  }));
}
function reset() {
  processing?.abort();
  processing = undefined;
  ready = undefined;
  cancel.hidden = true;
  download.disabled = true;
  delete status.dataset.processingMs;
  display([]);
}
async function convert() {
  reset();
  if (!snapshot) return;
  const controller = new AbortController();
  processing = controller;
  const start = performance.now();
  status.textContent = 'Подготовка пакета…';
  cancel.hidden = false;
  try {
    const result = await encodeKartochnayaSnapshotWithImages(snapshot, {
      slideIndex: Number(chooseCanvas.value), createdAt: new Date().toISOString(),
      signal: controller.signal, transcodeWebP, validatePixels,
    });
    if (processing !== controller) return;
    status.dataset.processingMs = String(performance.now() - start);
    display(result.diagnostics);
    if (!result.ok) {
      status.textContent = 'Холст отклонён. Файл обмена не создан.';
      return;
    }
    ready = result.bytes;
    status.textContent = 'Пакет готов. Холсты: ' + result.usage.slides + ' · Слои: ' + result.usage.nodes;
    download.disabled = false;
  } catch {
    if (processing === controller) status.textContent = 'Не удалось подготовить файл обмена.';
  } finally {
    if (processing === controller) {
      processing = undefined;
      cancel.hidden = true;
    }
  }
}

cancel.addEventListener('click', () => {
  reset();
  status.textContent = 'Подготовка пакета отменена.';
});

file.addEventListener('change', async () => {
  const request = ++revision;
  const selected = file.files?.[0];
  snapshot = undefined;
  chooseCanvas.replaceChildren();
  chooseCanvas.disabled = true;
  reset();
  if (!selected) {
    status.textContent = 'Выберите файл.';
    return;
  }
  status.textContent = 'Чтение JSON…';
  try {
    if (!selected.size || selected.size > EXCHANGE_LIMITS.jsonBytes) {
      status.textContent = 'Допустимый размер JSON от 1 байта до 8 МиБ.';
      return;
    }
    const bytes = new Uint8Array(await selected.arrayBuffer());
    if (request !== revision) return;
    snapshot = parseJson(bytes, '/snapshot', contextFor(EXCHANGE_LIMITS));
    const doc = snapshot?.format === 'kartochnaya-v1' ? snapshot.document : snapshot;
    const series = doc?.type === 'card' && Array.isArray(doc.slides) && doc.slides.length <= EXCHANGE_LIMITS.slides && doc.slides.length;
    const count = series || 1;
    const active = Number.isInteger(doc?.activeSlideIndex) ? Math.min(count - 1, Math.max(0, doc.activeSlideIndex)) : 0;
    for (let i = 0; i < count; i++) {
      const option = document.createElement('option');
      option.value = String(i);
      const label = series && doc.slides[i]?.label;
      option.textContent = 'Холст ' + (i + 1) + (typeof label === 'string' && label ? ' · ' + label.slice(0, 200) : '');
      option.selected = i === active;
      chooseCanvas.append(option);
    }
    chooseCanvas.disabled = count < 2;
    void convert();
  } catch (error) {
    if (request !== revision) return;
    if (error instanceof ExchangeError) display([error.diagnostic]);
    status.textContent = 'Не удалось прочитать JSON.';
  }
});
chooseCanvas.addEventListener('change', convert);

download.addEventListener('click', () => {
  if (!ready) return;
  const url = URL.createObjectURL(new Blob([ready], { type: 'application/zip' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'kartochnaya.kartofx';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
