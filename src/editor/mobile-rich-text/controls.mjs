import { mobileTextStyle } from '../mobile-text-style.mjs';
import { writeSelectedText } from './clipboard.mjs';
import { chooseSourceBackground, sourceBackgrounds } from './source-background.mjs';

export function keepTextFocus(root, host, getSession, { signal, suspendOnClick = false } = {}) {
 // Keep the keyboard and target in place until the first tap's click.
 const command = 'button,label.mp-auto-font,.mp-typography-panel :is(label.typography-rule,summary)';
 root.addEventListener('pointerdown', event => {
  const button = event.target.closest(command);
  const current = document.activeElement;
  const panelField = current?.closest('#mobilePropertyUI') && current.matches('input:not([type=range])');
  if (!button || (current !== host && !panelField) || event.button !== 0 || !event.isPrimary) return;
  getSession()?.remember();
  event.preventDefault();
  // The scroller must keep native horizontal panning and pointer cancellation.
  if (event.pointerType === 'touch' && event.isTrusted && !button.closest('[data-rich-scroll]')) {
   button.setPointerCapture(event.pointerId);
  }
 }, { capture: true, signal });
 root.addEventListener('click', event => {
  const button = event.target.closest(command);
  if (!button || button.disabled) return;
  if (suspendOnClick) getSession()?.suspendInput();
  const field = document.activeElement;
  if (field?.matches('#mobilePropertyUI input:is([type=number],[type=text],[type=search])')) field.blur();
 }, { capture: true, signal });
}

export function syncTextControls(find, session, { history, value }) {
 const { anchor, focus } = session?.traceState() ?? {};
 const range = anchor !== focus;
 const busy = session && session.phase !== 'confirmed';
 const bold = find('bold');
 if (bold) {
  const target = session?.formatTarget();
  bold.setAttribute('aria-pressed', String(range && mobileTextStyle(value, target, 'bold').value === true));
  bold.disabled = find('color-button').disabled = !!busy || !range;
 }
 find('undo').disabled = !!busy || history.index === 0;
 find('redo').disabled = !!busy || history.index === history.states.length - 1;
 find('clipboard-button').disabled = !!busy;
 for (const button of find('clipboard').querySelectorAll('[data-clipboard]')) {
  const action = button.dataset.clipboard;
  button.disabled = !!busy || ((action === 'copy' || action === 'cut') && !range) ||
   (action === 'select-all' && !value.text.length);
 }
 find('layer-button').textContent = (value.name || 'Текст') + ' ▾';
}

export function createSourceBackground(host) {
 let mode = 'auto', automatic;
 function show() {
  const background = mode === 'auto' ? automatic : mode;
  if (!background || host.dataset.background === background) return;
  host.dataset.background = background;
  host.style.setProperty('--source-bg', sourceBackgrounds[background]);
 }
 return {
  update(value, reset = false) {
   automatic = chooseSourceBackground(value, reset ? null : automatic);
   show();
  },
  select(value) {
   mode = value;
   show();
  },
 };
}

export function createClipboardControls(host, feedback, getSession, closePanel) {
 let request = 0, timer;
 function message(value = '') {
  clearTimeout(timer);
  feedback.textContent = value;
  if (value) timer = setTimeout(message, 3200);
 }
 function invalidate() {
  request++;
  message();
 }
 async function run(action) {
  const owner = getSession();
  if (!owner || owner.phase !== 'confirmed') return;
  const token = ++request;
  closePanel();
  message();
  if (action === 'select-all') return owner.selectAll();
  const edit = owner.clipboardTarget();
  if (!edit || (action !== 'paste' && !edit.text)) return;
  const stillActive = () => getSession() === owner && request === token;
  try {
   if (action === 'paste') {
    const text = await navigator.clipboard.readText();
    if (!stillActive()) return;
    if (!text) return message('В буфере нет текста.');
    if (!owner.applyClipboard(edit, text)) message('Позиция ввода изменилась. Повторите вставку.');
   } else {
    await writeSelectedText(host, edit.text);
    if (!stillActive()) return;
    if (action === 'cut' && !owner.applyClipboard(edit, '')) {
     message('Текст скопирован. Диапазон изменился.');
     return;
    }
    message(action === 'cut' ? 'Вырезано' : 'Скопировано');
   }
  } catch {
   if (!stillActive()) return;
   message(action === 'paste' ? 'Вставьте через системное меню или клавиатуру.' : 'Буфер недоступен. Используйте системное меню.');
  }
 }
 return { run, message, invalidate };
}
