import { applyTextStyle, replaceText } from '../../model/rich-text.mjs';
import { textGraphemes } from '../../model/text-case.mjs';
import { recordInlineHistory, moveInlineHistory } from '../../model/inline-text-history.mjs';
import { mobileTextStyle } from '../mobile-text-style.mjs';
import { createParagraphDOM, readSelection, setSelection } from './paragraph-dom.mjs';

const compositionTypes = new Set(['insertCompositionText', 'deleteCompositionText', 'deleteByComposition', 'insertFromComposition']);
const simpleDeletes = new Set(['deleteContentBackward', 'deleteContentForward']);
const targetDeletes = new Set(['deleteWordBackward', 'deleteWordForward', 'deleteSoftLineBackward', 'deleteSoftLineForward',
 'deleteHardLineBackward', 'deleteHardLineForward', 'deleteEntireSoftLine', 'deleteContent']);
const knownTypes = new Set([...compositionTypes, ...simpleDeletes, ...targetDeletes, 'insertText', 'insertReplacementText',
 'insertParagraph', 'insertLineBreak', 'insertFromPaste', 'insertFromDrop', 'deleteByCut', 'historyUndo', 'historyRedo',
 'formatBold', 'formatItalic', 'formatUnderline', 'formatStrikeThrough']);
const bounds = ({ anchor, focus }) => ({ start: Math.min(anchor, focus), end: Math.max(anchor, focus) });
const boundary = (text, offset) => offset === text.length || textGraphemes.segment(text).containing(offset)?.index === offset;
const caret = offset => ({ anchor: offset, focus: offset });
const validRange = (text, start, end) => start <= end && boundary(text, start) && boundary(text, end);
const plainText = text => typeof text === 'string' && text.isWellFormed();
const normalizeLF = text => text.replace(/\r\n?/gu, '\n');

export function createSession(host, layer, onChange, trace, { prepare = () => {}, owns = () => true } = {}) {
 const { history } = layer;
 const dom = createParagraphDOM(host);
 const abort = new AbortController();
 const listen = (target, type, listener) => target.addEventListener(type, event => {
  if (owns()) listener(event);
  else if (target === host) event.preventDefault();
 }, { signal: abort.signal });
 let selection = history.states[history.index].caret ?? caret(0);
 let scroll = layer.scroll ?? 0;
 let composing = false, pending = null, recovery = false, timer;
 let value = layer.value, revision = 0;
 let compositionText = '';

 const phase = () => recovery ? 'recovery' : composing ? 'composing' : pending ? 'pending' : 'confirmed';
 const busy = () => composing || !!pending;
 function project(focused = document.activeElement === host) {
  dom.render(value);
  if (focused) setSelection(dom.read(), selection);
  host.scrollTop = scroll;
 }
 function clean() {
  const map = dom.read();
  return map?.text === value.text ? map : null;
 }
 function remember() {
  if (!busy() && !recovery && document.activeElement === host) {
   selection = readSelection(clean()) ?? selection;
   scroll = host.scrollTop;
  }
  return selection;
 }
 function focus() {
  if (!owns() || busy() || recovery) return;
  host.focus({ preventScroll: true });
  setSelection(clean(), selection);
  host.scrollTop = scroll;
 }
 function clearPending() {
  clearTimeout(timer);
  pending = null;
 }
 function requireRecovery() {
  selection = pending?.selection ?? selection;
  clearPending();
  recovery = true;
  trace('recovery');
  onChange();
 }
 function restoreConfirmed() {
  if (!owns() || busy() || !recovery) return;
  recovery = false;
  compositionText = '';
  project();
  trace('restore');
  onChange();
 }
 function commit(next, before, after, action) {
  recordInlineHistory(history, value, before);
  const changed = next !== value;
  if (changed) {
   prepare(next, action);
   revision++;
  }
  value = layer.value = next;
  selection = after;
  recordInlineHistory(history, value, selection, action);
  compositionText = '';
  project();
  trace('commit');
  onChange(changed);
 }
 function replace(ordered, inserted, before = selection) {
  const { start, end } = ordered;
  if (!plainText(inserted) || !validRange(value.text, start, end)) return requireRecovery();
  const next = value.text.slice(start, end) === inserted ? value : replaceText(value, start, end, inserted);
  const offset = start + inserted.length;
  const cluster = textGraphemes.segment(next.text).containing(offset);
  const after = boundary(next.text, offset) ? offset : cluster.index + cluster.segment.length;
  commit(next, before, caret(after), 'input');
 }
 function travel(direction) {
  if (!owns() || busy() || recovery) return;
  remember();
  if (!clean()) return requireRecovery();
  recordInlineHistory(history, value, selection);
  const state = moveInlineHistory(history, direction);
  if (!state) return;
  revision++;
  value = layer.value = state.element;
  selection = state.caret ?? caret(0);
  project();
  trace(direction < 0 ? 'undo' : 'redo');
  onChange(true);
 }
 function format(command, color) {
  if (!owns() || busy() || recovery) return;
  const before = remember(), { start, end } = bounds(before);
  if (!clean()) return requireRecovery();
  if (start === end || !validRange(value.text, start, end)) return;
  const bold = command === 'bold' && mobileTextStyle(value, { kind: 'range', start, end }, 'bold').value === true;
  const patch = command === 'bold' ? { fontWeight: bold ? '400' : '700', bold: null } : { textColor: color };
  const next = applyTextStyle(value, start, end, patch, { preserveOverrides: true });
  if (JSON.stringify(value) !== JSON.stringify(next)) commit(next, before, before, command === 'bold' ? 'style' : 'color');
 }

 function clipboardTarget() {
  if (abort.signal.aborted || !owns() || phase() !== 'confirmed' || document.activeElement !== host) return null;
  const live = readSelection(clean());
  if (!live) return null;
  const range = bounds(live);
  if (!validRange(value.text, range.start, range.end)) return null;
  return { revision, selection: live, range, text: value.text.slice(range.start, range.end) };
 }
 function applyClipboard(edit, inserted) {
  const current = clipboardTarget();
  if (!current || edit.revision !== current.revision || !plainText(inserted) ||
   edit.selection.anchor !== current.selection.anchor || edit.selection.focus !== current.selection.focus) return false;
  scroll = host.scrollTop;
  replace(edit.range, normalizeLF(inserted), edit.selection);
  return true;
 }
 function selectAll() {
  if (!owns() || phase() !== 'confirmed') return;
  const map = clean();
  if (!map) return;
  if (document.activeElement !== host) focus();
  selection = { anchor: 0, focus: value.text.length };
  setSelection(map, selection);
  trace('select-all');
  onChange();
 }

 function target(event, map) {
  const ranges = event.getTargetRanges();
  if (ranges.length !== 1) return null;
  const { startContainer, startOffset, endContainer, endOffset } = ranges[0];
  const start = map.offset(startContainer, startOffset), end = map.offset(endContainer, endOffset);
  return start !== null && end !== null ? { start, end } : null;
 }

 function capture(event, ordered, data) {
  return ordered && validRange(value.text, ordered.start, ordered.end) ?
   { ...ordered, data, selection, owner: value, type: event?.inputType } : null;
 }
 function finishNative() {
  if (!owns() || !pending || composing) return;
  const edit = pending;
  if (edit.invalid || value !== edit.owner || document.activeElement !== host || (edit.type && !edit.input)) return requireRecovery();
  const map = dom.read();
  if (!edit.type && edit.data === '') {
   if (map?.text !== value.text) return requireRecovery();
   clearPending();
   compositionText = '';
   project();
   trace('cancel');
   onChange();
   return;
  }
  const expected = value.text.slice(0, edit.start) + edit.data + value.text.slice(edit.end);
  const offset = edit.start + edit.data.length, live = readSelection(map);
  if (map?.text !== expected || !boundary(expected, offset) || live?.anchor !== offset || live.focus !== offset) return requireRecovery();
  clearPending();
  replace(edit, edit.data, edit.selection);
 }
 function matchesComposition(event) {
  return compositionTypes.has(event.inputType) ||
   (!composing && event.inputType === 'insertText' && event.data === pending?.data);
 }
 function defer() {
  timer = setTimeout(finishNative, 0);
 }
 function report(event) {
  trace(event.type, event.inputType === undefined ? {} : {
   inputType: knownTypes.has(event.inputType) ? event.inputType : 'other',
   cancelable: event.cancelable, composing: event.isComposing,
  });
 }

 listen(host, 'compositionstart', event => {
  revision++;
  compositionText = '';
  if (recovery || busy()) {
   if (pending) pending.invalid = true;
  } else {
   const map = clean(), live = readSelection(map);
   if (live && document.activeElement === host) {
    selection = live;
    scroll = host.scrollTop;
    pending = capture(null, bounds(live), '');
   }
  }
  composing = true;
  report(event);
  onChange();
 });
 listen(host, 'compositionupdate', event => {
  compositionText = event.data;
  report(event);
 });
 listen(host, 'compositionend', event => {
  compositionText = event.data || compositionText;
  const wasComposing = composing;
  composing = false;
  if (!pending) {
   report(event);
   requireRecovery();
   return;
  }
  pending.data = event.data;
  if (!wasComposing || pending.type || !plainText(event.data) || /[\r\n]/u.test(event.data)) pending.invalid = true;
  report(event);
  defer();
  onChange();
 });

 listen(host, 'beforeinput', event => {
  report(event);
  const { inputType: type } = event;
  if (recovery) {
   event.preventDefault();
   return;
  }
  if (composing || (pending && !pending.type && matchesComposition(event))) {
   if (pending && !matchesComposition(event)) pending.invalid = true;
   if (!matchesComposition(event) && event.cancelable) event.preventDefault();
   return;
  }
  if (pending) finishNative();
  const map = clean(), live = readSelection(map);
  if (recovery || document.activeElement !== host || !live || event.isComposing || compositionTypes.has(type)) {
   event.preventDefault();
   return requireRecovery();
  }
  selection = live;
  scroll = host.scrollTop;
  const ordered = bounds(live);
  const targets = event.getTargetRanges();
  const exact = targets.length ? target(event, map) : null;
  if (event.cancelable) event.preventDefault();
  if (targets.length && !exact) return requireRecovery();

  if (type === 'historyUndo' || type === 'historyRedo') {
   if (event.cancelable) travel(type === 'historyUndo' ? -1 : 1);
   return;
  }
  if (type === 'formatBold' && event.cancelable) return format('bold');

  let range = exact ?? ordered, data = event.data;
  if (type === 'insertReplacementText' && !exact) return requireRecovery();
  if (type === 'insertParagraph' || type === 'insertLineBreak') {
   if (!event.cancelable) return requireRecovery();
   data = '\n';
  } else if (simpleDeletes.has(type)) {
   data = '';
   if (ordered.start === ordered.end && event.cancelable) {
    const offset = ordered.start;
    const backward = type === 'deleteContentBackward';
    const segment = textGraphemes.segment(value.text).containing(backward ? offset - 1 : offset);
    range = segment ? backward ? { start: segment.index, end: offset } :
     { start: offset, end: segment.index + segment.segment.length } : ordered;
   }
  } else if (targetDeletes.has(type)) {
   if (!exact) return requireRecovery();
   data = '';
  } else if (type !== 'insertText' && type !== 'insertReplacementText') {
   if (!event.cancelable) requireRecovery();
   return;
  }

  if (!plainText(data)) return requireRecovery();
  if (event.cancelable) replace(range, normalizeLF(data), live);
  else {
   pending = capture(event, range, data);
   if (!pending || /[\r\n]/u.test(data)) return requireRecovery();
   defer();
  }
 });

 listen(host, 'input', event => {
  report(event);
  if (pending?.type) {
   if (pending.input || event.inputType !== pending.type || (event.data ?? '') !== pending.data || event.isComposing) {
    pending.invalid = true;
   } else pending.input = true;
  } else if (pending && !matchesComposition(event)) pending.invalid = true;
  else if (!pending && !composing && !recovery && !clean()) requireRecovery();
 });
 listen(host, 'focusout', () => {
  if (pending) pending.invalid = true;
  trace('blur');
 });
 listen(host, 'focusin', () => trace('focus'));
 listen(document, 'selectionchange', () => {
  if (document.activeElement !== host) return;
  const previous = selection;
  remember();
  if (selection.anchor !== previous.anchor || selection.focus !== previous.focus) {
   trace('selectionchange');
   onChange();
  }
 });
 listen(host, 'keydown', event => {
  if (event.isComposing || (!event.ctrlKey && !event.metaKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === 'z' || key === 'y') {
   event.preventDefault();
   travel(key === 'y' || event.shiftKey ? 1 : -1);
  } else if (key === 'b') {
   event.preventDefault();
   format('bold');
  }
 });
 listen(host, 'paste', event => {
  event.preventDefault();
  if (busy() || recovery || document.activeElement !== host) return;
  const edit = clipboardTarget();
  const text = event.clipboardData?.getData('text/plain');
  if (edit && text) applyClipboard(edit, text);
 });
 for (const type of ['copy', 'cut']) listen(host, type, event => {
  event.preventDefault();
  if (busy() || recovery || document.activeElement !== host || !event.clipboardData) return;
  const edit = clipboardTarget();
  if (!edit?.text) return;
  event.clipboardData.setData('text/plain', edit.text);
  // Only the browser's native cut may edit through this event. Toolbar cut
  // writes through the system clipboard and waits for success independently.
  if (type === 'cut' && event.isTrusted) applyClipboard(edit, '');
 });
 for (const type of ['drop', 'dragover', 'dragstart']) listen(host, type, event => event.preventDefault());

 project(false);
 return {
  traceState() {
   const live = !busy() && !recovery && document.activeElement === host ? readSelection(clean()) : null;
   const { anchor, focus } = live ?? selection;
   return { phase: phase(), anchor, focus, direction: anchor === focus ? 'none' : anchor < focus ? 'forward' : 'backward', history: history.index };
  },
  get phase() { return phase(); }, get busy() { return busy(); },
  check() {
   if (busy() || !owns()) return false;
   if (!recovery && !clean()) requireRecovery();
   return !recovery;
  },
  recoveryText() {
   return compositionText || dom.read()?.text || host.innerText || host.textContent;
  },
  remember, focus, format, travel, restoreConfirmed, clipboardTarget, applyClipboard, selectAll,
  dispose() {
   remember();
   // Detach before the browser can deliver a terminal event to this owner.
   clearPending();
   abort.abort();
   recordInlineHistory(history, value, selection);
   layer.scroll = scroll;
  },
 };
}
