import { decodeExchange, encodeExchange, EXCHANGE_LIMITS, ExchangeError } from '../../src/exchange/index.mjs';

const file = document.querySelector('#package');
const download = document.querySelector('#download');
const output = document.querySelector('#result');
let decoded;
let revision = 0;

function show(value) {
  output.textContent = JSON.stringify(value, null, 2);
}

function showError(error) {
  show(error instanceof ExchangeError ? error.diagnostic : { severity: 'error', code: 'harness.io', path: '' });
}

file.addEventListener('change', async () => {
  const current = ++revision;
  decoded = undefined;
  download.disabled = true;
  show(null);
  const input = file.files[0];
  if (!input) return;
  try {
    if (input.size > EXCHANGE_LIMITS.archiveBytes) throw new ExchangeError('limit.exceeded', '/zip', 'archiveBytes');
    const bytes = await input.arrayBuffer();
    if (current !== revision) return;
    decoded = decodeExchange(new Uint8Array(bytes));
    show({
      usage: decoded.usage,
      documents: decoded.value.documents.map(({ name, slides }) => ({
        name, slides: slides.map(({ name, width, height }) => ({ name, width, height })),
      })),
      diagnostics: [...decoded.value.diagnostics, ...decoded.warnings],
      manifest: decoded.manifest,
    });
    download.disabled = false;
  } catch (error) {
    if (current === revision) showError(error);
  }
});

download.addEventListener('click', () => {
  if (!decoded) return;
  try {
    const { bytes } = encodeExchange(decoded.value);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
    const anchor = document.createElement('a');
    anchor.download = 'repacked.kartofx';
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    showError(error);
  }
});
