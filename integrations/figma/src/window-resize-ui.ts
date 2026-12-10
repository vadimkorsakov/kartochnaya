import { DEFAULT_WINDOW, windowSize } from './window-size.ts';

type Size = typeof DEFAULT_WINDOW;
type Drag = { id: number; x: number; y: number; start: Size };

export function installWindowResize(grip: HTMLButtonElement, send: (size: Size, seq: number, done: boolean) => void) {
  let drag: Drag | undefined;
  let actual = DEFAULT_WINDOW;
  let queued: { size: Size; done: boolean } | undefined;
  let sent: Size | undefined;
  let seq = 0, pending = 0, frame = 0;
  let acknowledgeTimer: ReturnType<typeof setTimeout>;
  let captureTimer: ReturnType<typeof setTimeout>;

  const sameSize = (a: Size | undefined, b: Size) => a?.width === b.width && a.height === b.height;
  function schedule() {
    if (!pending && !frame && queued) frame = requestAnimationFrame(flush);
  }
  function flush() {
    frame = 0;
    const next = queued;
    queued = undefined;
    if (!next || (!next.done && sameSize(sent, next.size))) return;
    sent = next.size;
    pending = ++seq;
    send(next.size, pending, next.done);
    acknowledgeTimer = setTimeout(() => {
      // If the host stopped relaying messages, release the gesture without
      // building up a queue of resize calls.
      pending = 0;
      queued = undefined;
      finish();
    }, 1200);
  }
  function move(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    if (!(event.buttons & 1)) { finish(); return; }
    clearTimeout(captureTimer);
    const { x, y, start } = drag;
    // The host may move the iframe as it resizes. Viewport coordinates would
    // feed that movement back into the requested size.
    queued = { size: windowSize({
      width: start.width + event.screenX - x,
      height: start.height + event.screenY - y,
    }), done: false };
    if (!grip.hasPointerCapture(drag.id)) {
      try { grip.setPointerCapture(drag.id); } catch { /* Window listeners still receive in-frame events. */ }
    }
    schedule();
  }
  function finish() {
    if (!drag) return;
    const id = drag.id;
    drag = undefined;
    clearTimeout(captureTimer);
    grip.removeAttribute('data-resizing');
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
    queued = { size: queued?.size || sent || actual, done: true };
    schedule();
  }
  grip.addEventListener('pointerdown', event => {
    if (grip.disabled || event.button !== 0 || drag) return;
    event.preventDefault();
    drag = { id: event.pointerId, x: event.screenX, y: event.screenY, start: sent && pending ? sent : actual };
    grip.setAttribute('data-resizing', '');
    try { grip.setPointerCapture(event.pointerId); } catch { /* Window fallback. */ }
  });
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    // Pointerup has buttons=0, but its final coordinates still count.
    queued = { size: windowSize({ width: drag.start.width + event.screenX - drag.x,
      height: drag.start.height + event.screenY - drag.y }), done: true };
    finish();
  }, true);
  window.addEventListener('pointercancel', event => {
    if (drag?.id === event.pointerId) finish();
  }, true);
  grip.addEventListener('lostpointercapture', event => {
    if (drag?.id !== event.pointerId) return;
    // Some hosts briefly release capture while relaying a resize. A following
    // in-frame move with the button still down can reacquire it.
    clearTimeout(captureTimer);
    captureTimer = setTimeout(finish, 900);
  });
  window.addEventListener('blur', finish);
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); });
  grip.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 32 : 8;
    const start = queued?.size || (pending && sent) || actual;
    const width = start.width + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0);
    const height = start.height + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0);
    queued = { size: windowSize({ width, height }), done: true };
    schedule();
  });
  return (size: Size, receivedSeq: number) => {
    if (receivedSeq && receivedSeq !== pending) return;
    actual = size;
    sent = size;
    grip.disabled = false;
    if (receivedSeq) {
      clearTimeout(acknowledgeTimer);
      pending = 0;
      schedule();
    }
  };
}
