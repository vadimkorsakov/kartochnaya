import { viewMarkup } from './view.mjs';
import { createSession } from './session.mjs';
import { createPreviewCamera } from './preview-camera.mjs';
import { keepTextFocus, syncTextControls, createSourceBackground, createClipboardControls } from './controls.mjs';

export const mobileRichTextPreference = 'kartochnaya-mobile-text-editor';

export function mobileRichTextFallback(layer, fontAvailable, supportedEffect) {
 if (layer.textMode && layer.textMode !== 'horizontal' || layer.textPathId || layer.mobileArcRadius) return 'режим текста';
 if (layer.rotation || layer.flipX || layer.flipY) return 'поворот или отражение';
 if (layer.fillType && !['solid', 'gradient'].includes(layer.fillType)) return 'заливка';
 if (layer.mask || layer.maskSrc || layer.layerMaskSrc || layer.clipped) return 'маска или отсечение';
 if (layer.blendMode && !['normal', 'source-over'].includes(layer.blendMode)) return 'режим наложения';
 if (layer.effects?.some(effect => effect.enabled !== false && !supportedEffect(effect, layer))) return 'эффекты слоя';
 if (typeof layer.text !== 'string' || !layer.text.isWellFormed() || layer.text.includes('\r')) return 'формат исходного текста';
 if (!fontAvailable(layer)) return 'шрифт недоступен или ещё загружается';
 return '';
}

export function openMobileRichTextView({ layer, card, title, owns, prepare, paint, hasTextProjection, layers, selectLayer, finish, viewportChanged, mountFormatting, fonts }) {
 const abort = new AbortController();
 const root = document.createElement('dialog');
 root.id = 'mobileRichText';
 root.dataset.mode = 'combined';
 root.setAttribute('aria-labelledby', 'mobileRichTextTitle');
 root.innerHTML = viewMarkup;
 const find = id => root.querySelector('#' + id);
 const listen = (target, type, listener, capture = false) => target.addEventListener(type, listener, { signal: abort.signal, capture });
 const host = find('source'), editing = find('editing'), canvas = find('card'), notice = find('notice');
 const projectionNote = document.createElement('p');
 projectionNote.id = 'source-projection-note';
 projectionNote.textContent = 'Исходный текст. Преобразования видны на карточке.';
 projectionNote.hidden = true;
 host.before(projectionNote);
 function syncProjection(value) {
  projectionNote.hidden = !hasTextProjection(value);
  if (projectionNote.hidden) host.removeAttribute('aria-describedby');
  else host.setAttribute('aria-describedby', projectionNote.id);
 }
 const panels = { clipboard: 'clipboard-button', 'text-layers': 'layer-button', more: 'more-button', trace: 'trace-button' };
 const traceLog = [];
 const mode = () => root.dataset.mode;
 const background = createSourceBackground(host);
 let panel, frame = 0, queuedAt, needsPaint = true, exitRequested = false, viewportDeferred = false;
 let session, formatting;
 const clipboard = createClipboardControls(host, find('clipboard-feedback'), () => owns() ? session : null, () => setPanel(null));
 const camera = createPreviewCamera({
  viewport: find('preview-viewport'), artboard: find('artboard'), card,
  zoomIn: find('zoom-in'), zoomOut: find('zoom-out'), mode, signal: abort.signal,
 });
 const pixelsPerUnit = Math.min(1, 8192 / card.width, 8192 / card.height, Math.sqrt(8000000 / (card.width * card.height)));
 canvas.width = Math.max(1, Math.round(card.width * pixelsPerUnit));
 canvas.height = Math.max(1, Math.round(card.height * pixelsPerUnit));
 Object.assign(canvas.style, { width: card.width + 'px', height: card.height + 'px' });
 const { x, y, w, h } = layer.value;
 Object.assign(find('outline').style, {
  left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px',
 });
 const heading = root.querySelector('h1');
 heading.id = 'mobileRichTextTitle';
 root.querySelector('.brand').textContent = title;
 heading.textContent = 'Форматированный текст';
 find('workspace').hidden = false;
 find('tools').hidden = false;
 host.setAttribute('autofocus', '');
 find('about-button').hidden = true;
 find('about').remove();
 const cancel = document.createElement('button');
 cancel.type = 'button';
 cancel.textContent = 'Отменить правку';
 find('more').append(cancel);
 const message = document.createElement('p');
 message.className = 'rich-message';
 const recovery = document.createElement('div');
 recovery.className = 'rich-recovery';
 recovery.hidden = true;
 const copy = document.createElement('button');
 copy.type = 'button';
 copy.textContent = 'Копировать неподтверждённый текст';
 const restore = document.createElement('button');
 restore.type = 'button';
 restore.textContent = 'Восстановить подтверждённое';
 const discard = document.createElement('button');
 discard.type = 'button';
 discard.textContent = 'Отменить правку';
 const recoveryField = document.createElement('textarea');
 recoveryField.setAttribute('aria-label', 'Неподтверждённый текст для копирования');
 recoveryField.readOnly = true;
 recoveryField.hidden = true;
 recovery.append(copy, restore, discard, recoveryField);
 notice.replaceChildren(message, recovery);
 const notify = value => {
  message.textContent = value;
  notice.hidden = !value && recovery.hidden;
 };
 const round = value => Math.round(value * 100) / 100;
 function trace(event, detail = {}) {
  const view = window.visualViewport;
  traceLog.push({
   ms: round(performance.now()), event, mode: mode(), ...session?.traceState(),
   viewport: [innerWidth, innerHeight, Math.round(view?.width ?? innerWidth), Math.round(view?.height ?? innerHeight)], ...detail,
  });
  if (traceLog.length > 240) traceLog.shift();
 }
 function schedulePreview(invalidate = true) {
  if (invalidate) needsPaint = true;
  if (!needsPaint || frame || mode() === 'text' || !owns()) return;
  queuedAt = performance.now();
  frame = requestAnimationFrame(() => {
   frame = 0;
   if (!owns() || mode() === 'text') return;
   const start = performance.now(), context = canvas.getContext('2d');
   if (!context) return notify('Предпросмотр недоступен.');
   context.resetTransform();
   context.clearRect(0, 0, canvas.width, canvas.height);
   context.scale(canvas.width / card.width, canvas.height / card.height);
   try {
    context.save();
    try { paint(context, session.displayValue()); }
    finally { context.restore(); }
    needsPaint = false;
    trace('preview', { paintMs: round(performance.now() - start), queuedToPaintMs: round(performance.now() - queuedAt) });
   } catch (error) {
    console.error(error);
    notify('Не удалось обновить предпросмотр.');
   }
  });
 }
 function syncControls() {
  syncTextControls(find, session, layer);
  formatting?.sync();
  root.dataset.phase = session.phase;
  const invalid = !owns();
  const recovering = session.phase === 'recovery';
  recovery.hidden = !(recovering || invalid || exitRequested && session.busy);
  restore.hidden = invalid || !recovering;
  discard.hidden = session.busy && !invalid;
  if (invalid) notify('Слой изменился. Скопируйте текст и отмените правку.');
  else if (recovering) notify('Ввод не подтверждён. Скопируйте его, восстановите текст или отмените правку.');
  else if (exitRequested && session.busy) notify('Завершите ввод на клавиатуре, затем повторите действие.');
  if (recovery.hidden && !recoveryField.hidden) {
   recoveryField.hidden = true;
   recoveryField.value = '';
  }
  notice.hidden = !message.textContent && recovery.hidden;
  if (mode() === 'full' && !session.busy && !editing.inert) {
   session.suspendInput();
   editing.inert = true;
   find('back').focus({ preventScroll: true });
  }
 }
 function setMode(next) {
  root.dataset.mode = next;
  find('tools').hidden = next === 'full';
  find('return-bar').hidden = next !== 'full';
  find('restore-preview').hidden = next !== 'text';
  find('preview-controls').hidden = next !== 'combined';
  editing.inert = false;
  camera.update();
  syncControls();
  schedulePreview(false);
  trace('mode');
 }
 function setPanel(next) {
  if (next) formatting?.close();
  if (panel) {
   find(panel).hidden = true;
   find(panels[panel]).setAttribute('aria-expanded', 'false');
  }
  panel = next;
  if (next) {
   find(next).hidden = false;
   find(panels[next]).setAttribute('aria-expanded', 'true');
   if (next === 'trace') {
    find('trace-data').value = traceLog.map(entry => JSON.stringify(entry)).join('\n');
    find('copy-status').textContent = '';
   }
  }
  trace('panel', { panel });
 }
 function confirmExit(callback) {
  if (!session.check()) {
   setPanel(null);
   exitRequested = true;
   syncControls();
   return;
  }
  callback();
 }
 function updateViewport() {
  // Keep the track under the pointer while closing an exact field's keyboard.
  if (formatting?.hasPointer()) { viewportDeferred = true; return; }
  viewportDeferred = false;
  const viewport = window.visualViewport, height = viewport?.height ?? innerHeight;
  root.style.setProperty('--view-height', height + 'px');
  root.style.setProperty('--view-top', (viewport?.offsetTop ?? 0) + 'px');
  root.toggleAttribute('data-short', height < 460);
  root.toggleAttribute('data-very-short', height < 340);
  formatting?.resize();
  trace('viewport');
 }
 function back(imeVisible) {
  trace('back');
  if (imeVisible && document.activeElement === host) session.suspendInput();
  else if (panel) setPanel(null);
  else if (formatting?.back(imeVisible)) return;
  else if (mode() === 'full') setMode('combined');
  else confirmExit(() => finish(false));
 }
 function bind(id, listener) { listen(find(id), 'click', listener); }
 function bindHistory(id, direction) {
  const button = find(id);
  bind(id, () => session.travel(direction));
  // Chromium can deliver a touch release without a click after a picker drag.
  // Activate on release and consume the native click to travel exactly once.
  let released = false;
  listen(button, 'touchstart', () => { released = false; });
  listen(button, 'pointerup', event => { released = event.isPrimary && event.pointerType === 'touch'; });
  listen(button, 'touchend', event => {
   if (!released) return;
   released = false;
   if (!event.cancelable || event.defaultPrevented || button.disabled ||
       event.touches.length || event.changedTouches.length !== 1) return;
   const { clientX, clientY } = event.changedTouches[0];
   if (!button.contains(document.elementFromPoint(clientX, clientY))) return;
   event.preventDefault();
   button.click();
  });
 }
 for (const [name, id] of Object.entries(panels)) bind(id, () => {
  if (session.busy) return;
  if (name === 'clipboard') clipboard.message();
  setPanel(panel === name ? null : name);
 });
 for (const button of root.querySelectorAll('[data-close]')) listen(button, 'click', () => setPanel(null));
 for (const button of root.querySelectorAll('[data-clipboard]')) listen(button, 'click', () => clipboard.run(button.dataset.clipboard));
 for (const button of root.querySelectorAll('[data-source-background]')) listen(button, 'click', () => {
  background.select(button.dataset.sourceBackground);
  for (const choice of root.querySelectorAll('[data-source-background]')) choice.setAttribute('aria-pressed', String(choice === button));
  setPanel(null);
 });
 for (const item of layers) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = item.name;
  if (item.current) button.setAttribute('aria-current', 'true');
  button.disabled = item.locked;
  if (item.fallback) button.textContent += ' · классический';
  listen(button, 'click', () => {
   if (item.current) setPanel(null);
   else confirmExit(() => selectLayer(item.id));
  });
  find('text-layers').append(button);
 }
 bindHistory('undo', -1);
 bindHistory('redo', 1);
 bind('done', () => confirmExit(() => finish(false)));
 bind('full', () => {
  session.remember();
  formatting?.close();
  setPanel(null);
  setMode('full');
 });
 bind('back', () => back(false));
 bind('toggle', () => setMode('text'));
 bind('restore-preview', () => setMode('combined'));
 function copyField(field) {
  if (document.execCommand('copy')) return true;
  field.focus();
  field.select();
  return false;
 }
 bind('copy', () => {
  const field = find('trace-data');
  field.focus();
  field.select();
  find('copy-status').textContent = copyField(field) ? 'Скопировано' : 'Трасса выделена. Используйте «Копировать».';
 });
 listen(copy, 'click', async () => {
  const value = owns() ? session.recoveryText() : layer.value.text;
  try {
   await navigator.clipboard.writeText(value);
   if (!abort.signal.aborted) notify('Текст скопирован.');
  } catch {
   if (abort.signal.aborted) return;
   if (session.busy) return notify('Завершите ввод на клавиатуре, чтобы выделить текст для копирования.');
   recoveryField.value = value;
   recoveryField.hidden = false;
   recoveryField.focus();
   recoveryField.select();
   notify(copyField(recoveryField) ? 'Текст скопирован.' : 'Текст выделен. Используйте «Копировать».');
  }
 });
 listen(restore, 'click', () => {
  exitRequested = false;
  notify('');
  session.restoreConfirmed();
 });
 listen(discard, 'click', () => finish(true));
 listen(cancel, 'click', () => confirmExit(() => finish(true)));
 listen(root, 'cancel', event => { event.preventDefault(); back(false); });
 listen(root, 'keydown', event => {
  event.stopPropagation();
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing) {
   event.preventDefault();
   confirmExit(() => finish(false));
  }
 });
 for (const target of [window, window.visualViewport].filter(Boolean)) listen(target, 'resize', updateViewport);
 if (window.visualViewport) listen(window.visualViewport, 'scroll', updateViewport);
 listen(root, 'focusin', viewportChanged);
 listen(root, 'focusout', viewportChanged);
 for (const type of ['loadingdone', 'loadingerror']) listen(document.fonts, type, () => {
  schedulePreview();
  formatting?.sync();
 });
 keepTextFocus(root, host, () => session, { signal: abort.signal, suspendOnClick: true });
 session = createSession(host, layer, (changed, action) => {
  if (changed) {
   background.update(session.displayValue());
   syncProjection(session.displayValue());
   schedulePreview();
  }
  if (session.phase === 'confirmed' && exitRequested) {
   exitRequested = false;
   notify('');
  }
  if (action === 'history') formatting?.history();
  syncControls();
 }, trace, { prepare, owns, fonts, advanced: true });
 find('bold').remove();
 find('color-button').remove();
 find('colors').remove();
 find('done').title = find('done').getAttribute('aria-label');
 formatting = mountFormatting({
  root, toolbar: find('tools'), canvas, session, listen, owns, notify,
  flushViewport() { if (viewportDeferred) updateViewport(); },
  open() { setPanel(null); },
  showPreview() { if (mode() === 'text') setMode('combined'); },
 });
 document.body.append(root);
 root.showModal();
 updateViewport();
 background.update(layer.value, true);
 syncProjection(layer.value);
 camera.focus(layer.value);
 syncControls();
 session.focus();
 schedulePreview();
 trace('open');
 return {
  back, focus: session.focus, notify, schedulePreview, travel: session.travel,
  check: session.check, invalidate: syncControls,
  hasDraft: () => layer.history.index > 0 || session.phase !== 'confirmed' || !session.check(),
  dispose() {
   clipboard.invalidate();
   formatting.dispose();
   session.dispose();
   abort.abort();
   cancelAnimationFrame(frame);
   root.close();
   root.remove();
   canvas.width = canvas.height = 0;
  },
 };
}
