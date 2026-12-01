import { createCard, createPreview } from './card.mjs';
import { createPreviewCamera } from '../../editor/mobile-rich-text/preview-camera.mjs';
import { createSession } from '../../editor/mobile-rich-text/session.mjs';
import { keepTextFocus, syncTextControls, createSourceBackground, createClipboardControls } from '../../editor/mobile-rich-text/controls.mjs';

import { viewMarkup } from '../../editor/mobile-rich-text/view.mjs';

document.getElementById('lab').insertAdjacentHTML('beforeend', viewMarkup);
const $ = id => document.getElementById(id);
const lab = $('lab'), host = $('source'), editing = $('editing');
const card = createCard();
const editable = card.layers.filter(layer => layer.history);
const paint = createPreview($('card'), card);
const traceLog = [];
const panels = { clipboard: $('clipboard-button'), 'text-layers': $('layer-button'), colors: $('color-button'), about: $('about-button'), more: $('more-button'), trace: $('trace-button') };
let selected = editable.find(layer => layer.value.id === 'body');
let session, panel, queuedFrame = 0, queuedAt = 0, previewReturn = 'combined';
let popExpected = false;
const background = createSourceBackground(host);
const clipboard = createClipboardControls(host, $('clipboard-feedback'), () => session, () => setPanel(null));
const mode = () => lab.dataset.mode;
const camera = createPreviewCamera({
 viewport: $('preview-viewport'), artboard: $('artboard'), card,
 zoomIn: $('zoom-in'), zoomOut: $('zoom-out'), mode,
});
const editingMode = () => mode() === 'combined' || mode() === 'text';
const round = value => Math.round(value * 100) / 100;

function trace(event, detail = {}) {
 const view = window.visualViewport;
 traceLog.push({
  ms: round(performance.now()), event, mode: mode(), ...session?.traceState(),
  viewport: [innerWidth, innerHeight, Math.round(view?.width ?? innerWidth), Math.round(view?.height ?? innerHeight)], ...detail,
 });
 if (traceLog.length > 240) traceLog.shift();
}
function updateTrace() {
 $('trace-data').value = traceLog.map(entry => JSON.stringify(entry)).join('\n');
}
function updateViewport() {
 const height = window.visualViewport?.height ?? innerHeight;
 lab.style.setProperty('--view-height', height + 'px');
 lab.toggleAttribute('data-short', height < 460);
 trace('viewport');
}
function schedulePreview() {
 if (queuedFrame) return;
 queuedAt = performance.now();
 queuedFrame = requestAnimationFrame(() => {
  queuedFrame = 0;
  const start = performance.now();
  paint();
  trace('preview', { paintMs: round(performance.now() - start), queuedToPaintMs: round(performance.now() - queuedAt) });
 });
}

function syncControls() {
 syncTextControls($, session, selected);
 lab.dataset.phase = session?.phase ?? 'confirmed';
 const notice = $('notice');
 const recovery = session?.phase === 'recovery';
 const waiting = mode() === 'full' && session?.busy;
 const showNotice = recovery || waiting;
 if (notice.hidden !== !showNotice || notice.dataset.recovery !== String(recovery)) {
  notice.hidden = !showNotice;
  notice.dataset.recovery = String(recovery);
  notice.replaceChildren();
  if (recovery) {
   const restore = document.createElement('button');
   restore.type = 'button';
   restore.textContent = 'Восстановить';
   restore.addEventListener('click', () => {
    session?.restoreConfirmed();
    if (editingMode()) session?.focus();
   });
   notice.append('Ввод не подтверждён.', restore);
  } else if (waiting) notice.textContent = 'Завершите ввод на клавиатуре для обновления карточки.';
 }
 if (mode() === 'full' && !session?.busy && !editing.inert) {
  host.blur();
  editing.inert = true;
  $('back').focus({ preventScroll: true });
 }
}
function setMode(next) {
 lab.dataset.mode = next;
 $('intro').hidden = next !== 'intro';
 $('workspace').hidden = next === 'intro';
 $('tools').hidden = !editingMode();
 $('return-bar').hidden = next !== 'full' && next !== 'done';
 $('back').textContent = next === 'done' ? 'Редактировать текст' : 'К редактированию';
 $('restore-preview').hidden = next !== 'text';
 $('preview-controls').hidden = next !== 'combined';
 camera.update();
 editing.inert = next === 'done' || next === 'intro';
 syncControls();
 trace('mode');
}
function markLayer() {
 const { x, y, w, h } = selected.value;
 Object.assign($('outline').style, {
  left: x / card.width * 100 + '%', top: y / card.height * 100 + '%',
  width: w / card.width * 100 + '%', height: h / card.height * 100 + '%',
 });
}
function openSession() {
 session = createSession(host, selected, changed => {
  if (changed) {
   background.update(selected.value);
   schedulePreview();
  }
  syncControls();
 }, trace);
 background.update(selected.value, true);
 markLayer();
 camera.focus(selected.value);
}
function closeSession() {
 clipboard.invalidate();
 session?.dispose();
 session = null;
 host.blur();
 host.replaceChildren();
}
function begin() {
 openSession();
 setMode('combined');
 schedulePreview();
 if (!history.state?.m21Editing) history.pushState({ m21Editing: true }, '');
 session.focus();
}
function done(fromBack = false) {
 if (panel) setPanel(null);
 trace('done');
 closeSession();
 setMode('done');
 $('back').focus({ preventScroll: true });
 if (!fromBack && history.state?.m21Editing) {
  popExpected = true;
  history.back();
 }
}
function full() {
 session.remember();
 previewReturn = mode();
 if (panel) setPanel(null);
 setMode('full');
}
function returnToEdit() {
 if (mode() === 'done') return begin();
 setMode(previewReturn);
 session.focus();
}

function setPanel(next, resume = false) {
 if (panel) {
  $(panel).hidden = true;
  panels[panel].setAttribute('aria-expanded', 'false');
 }
 panel = next;
 if (next) {
  session?.remember();
  $(next).hidden = false;
  panels[next].setAttribute('aria-expanded', 'true');
  if (next === 'trace') {
   $('copy-status').textContent = '';
   updateTrace();
  }
  const keepEditorFocus = (next === 'clipboard' || next === 'more') && document.activeElement === host;
  if (!session?.busy && !keepEditorFocus) $(next).querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
 } else if (resume && editingMode() && document.activeElement !== host) session?.focus();
 trace('panel', { panel });
}
function togglePanel(next) {
 if (session?.busy) return;
 if (next === 'clipboard') clipboard.message();
 setPanel(panel === next ? null : next, panel === next);
}
for (const [name, button] of Object.entries(panels)) button.addEventListener('click', () => togglePanel(name));
for (const button of document.querySelectorAll('[data-clipboard]')) {
 button.addEventListener('click', () => clipboard.run(button.dataset.clipboard));
}
for (const button of document.querySelectorAll('[data-source-background]')) {
 button.addEventListener('click', () => {
  background.select(button.dataset.sourceBackground);
  for (const choice of $('more').querySelectorAll('[data-source-background]')) {
   choice.setAttribute('aria-pressed', String(choice === button));
  }
  setPanel(null, true);
 });
}
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => setPanel(null, true));

for (const layer of editable) {
 const button = document.createElement('button');
 button.type = 'button';
 button.textContent = layer.value.name;
 button.addEventListener('click', () => {
  if (session.busy) return;
  setPanel(null);
  if (selected !== layer) {
   closeSession();
   selected = layer;
   openSession();
   syncControls();
   trace('layer', { layer: selected.value.id });
  }
  session.focus();
 });
 $('text-layers').append(button);
}
for (const button of document.querySelectorAll('[data-color]')) {
 button.style.setProperty('--swatch', button.dataset.color);
 button.addEventListener('click', () => {
  session?.format('textColor', button.dataset.color);
  setPanel(null, true);
 });
}

keepTextFocus(lab, host, () => session);

$('start').addEventListener('click', begin);
$('undo').addEventListener('click', () => session.travel(-1));
$('redo').addEventListener('click', () => session.travel(1));
$('bold').addEventListener('click', () => session.format('bold'));
$('done').addEventListener('click', () => done());
$('full').addEventListener('click', full);
$('back').addEventListener('click', returnToEdit);
$('toggle').addEventListener('click', () => setMode('text'));
$('restore-preview').addEventListener('click', () => setMode('combined'));
$('copy').addEventListener('click', () => {
 updateTrace();
 const field = $('trace-data');
 field.focus();
 field.select();
 $('copy-status').textContent = document.execCommand('copy') ? 'Скопировано' : 'Трасса выделена. Используйте «Копировать».';
});

function onBack() {
 trace('back');
 if (panel) setPanel(null, true);
 else if (mode() === 'full') returnToEdit();
 else if (session) done(true);
}
window.addEventListener('popstate', () => {
 if (popExpected) {
  popExpected = false;
  return;
 }
 if (session && (panel || mode() === 'full')) history.pushState({ m21Editing: true }, '');
 onBack();
});
window.addEventListener('keydown', event => {
 if (event.key !== 'Escape' || event.isComposing || session?.busy) return;
 if (panel || mode() === 'full') onBack();
 else if (session) done();
});
window.addEventListener('pagehide', () => {
 if (!session) return;
 closeSession();
 setMode('done');
});
window.addEventListener('resize', updateViewport);
window.visualViewport?.addEventListener('resize', updateViewport);
updateViewport();
