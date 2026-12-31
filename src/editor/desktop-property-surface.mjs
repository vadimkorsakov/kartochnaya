const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

export function placePropertyWindow(root, {x,y}, top, maxBottom = innerHeight - 8) {
  const margin = 8;
  root.style.left = clamp(x, margin, Math.max(margin, innerWidth - root.offsetWidth - margin)) + 'px';
  root.style.top = clamp(y, top, Math.max(top, maxBottom - root.offsetHeight)) + 'px';
}

export function createDesktopPropertySurface({ root, inspectorContent, toolbar, trigger, valid, cancel, back, onPosition, onMode }) {
  const title = root.querySelector('.property-surface-head');
  const body = root.querySelector('.property-surface-body');
  const childSlot = root.querySelector('.property-surface-child');
  const label = root.querySelector('#desktopPropertyTitle');
  const inspector = inspectorContent.parentElement;
  const modeButton = root.querySelector('[data-property-mode]');
  const backButton = root.querySelector('[data-property-back]');
  let child = null;
  let owner = null, position = null, drag = null, frame = 0, scrollTop = 0;
  let kind = 'typography', surfaceTitle = 'Типографика', surfaceBackLabel = 'Назад к типографике', surfaceTrigger = trigger;

  function place() {
    frame = 0;
    if (!owner) return;
    if (root.dataset.mode !== 'float') { onPosition(); return; }
    const anchor = surfaceTrigger()?.getBoundingClientRect() ?? inspector.getBoundingClientRect();
    const inspectorRect = inspector.getBoundingClientRect();
    const minimumTop = Math.max(inspectorRect.top, toolbar.getBoundingClientRect().bottom) + 8;
    const status = document.querySelector('.stage-status');
    const statusRect = status?.getClientRects().length ? status.getBoundingClientRect() : null;
    const bottomLimit = statusRect ? Math.min(innerHeight - 8, statusRect.top - 8) : innerHeight - 8;
    root.style.maxHeight = Math.max(120, bottomLimit - minimumTop) + 'px';
    const x = position?.x ?? Math.min(anchor.left, inspectorRect.left) - root.offsetWidth - 10;
    const y = position?.y ?? Math.max(minimumTop, anchor.top - 8);
    placePropertyWindow(root, {x,y}, minimumTop, bottomLimit);
    onPosition();
  }

  function schedulePlacement() {
    if (owner && !frame) frame = requestAnimationFrame(place);
  }

  function endDrag(event) {
    if (!drag || (event && event.pointerId !== drag.id)) return;
    const { id, before } = drag;
    drag = null;
    if (event?.type !== 'pointerup') position = before;
    if (title.hasPointerCapture(id)) title.releasePointerCapture(id);
    schedulePlacement();
  }

  function setMode(mode) {
    endDrag();
    if (mode === 'panel') {
      scrollTop = inspector.scrollTop;
      inspectorContent.hidden = true;
      inspector.scrollTop = 0;
    } else {
      inspectorContent.hidden = false;
      inspector.scrollTop = scrollTop;
    }
    root.dataset.mode = mode;
    onMode?.(mode);
    const name = mode === 'panel' ? 'Открыть в окне' : 'Открыть в правой панели';
    modeButton.title = name;
    modeButton.setAttribute('aria-label', name);
    modeButton.querySelector('.ds-symbol').textContent = mode === 'panel' ? '\ue89e' : '\uf7e4';
    place();
  }

  function close(restoreFocus = false) {
    if (!owner) return;
    const wasPanel = root.dataset.mode === 'panel';
    owner = null;
    cancel();
    if (child) leave(child);
    endDrag();
    position = null;
    root.hidden = true;
    onMode?.(null);
    body.replaceChildren();
    inspectorContent.hidden = false;
    if (wasPanel) inspector.scrollTop = scrollTop;
    const opener = surfaceTrigger();
    opener?.setAttribute('aria-expanded', 'false');
    kind = 'typography';
    surfaceTitle = 'Типографика';
    surfaceBackLabel = 'Назад к типографике';
    surfaceTrigger = trigger;
    if (restoreFocus && opener?.isConnected && !opener.disabled) opener.focus({ preventScroll: true });
  }

  function sync() {
    if (owner && !valid(owner)) close();
    if (owner) {
      surfaceTrigger()?.setAttribute('aria-expanded', 'true');
      schedulePlacement();
    }
    return !!owner;
  }

  function open(target, mode, html, pointer = false, options = {}) {
    if (owner) close();
    kind = options.kind || 'typography';
    surfaceTitle = options.title || 'Типографика';
    surfaceBackLabel = options.backLabel || (kind === 'typography' ? 'Назад к типографике' : 'Назад');
    surfaceTrigger = options.trigger || trigger;
    owner = target;
    scrollTop = inspector.scrollTop;
    label.textContent = surfaceTitle;
    backButton.title = 'Назад к свойствам';
    backButton.setAttribute('aria-label', backButton.title);
    body.innerHTML = html;
    body.scrollTop = 0;
    root.hidden = false;
    root.dataset.kind = kind;
    surfaceTrigger()?.setAttribute('aria-expanded', 'true');
    setMode(mode);
    (pointer ? root : backButton).focus({ preventScroll: true });
  }

  title.addEventListener('pointerdown', event => {
    if (!owner || root.dataset.mode !== 'float' || event.button !== 0 || event.target.closest('button')) return;
    event.preventDefault();
    const box = root.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX - box.left, y: event.clientY - box.top, before: position };
    title.setPointerCapture(event.pointerId);
  });
  title.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    position = { x: event.clientX - drag.x, y: event.clientY - drag.y };
    schedulePlacement();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) title.addEventListener(type, endDrag);
  window.addEventListener('blur', () => endDrag());
  window.addEventListener('resize', schedulePlacement);
  new ResizeObserver(schedulePlacement).observe(root);
  inspector.addEventListener('scroll', schedulePlacement, { passive: true });

  for (const type of ['pointerdown', 'click', 'input', 'change', 'keydown']) {
    root.addEventListener(type, event => {
      if (sync() && !event.target.closest('[hidden]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  modeButton.addEventListener('click', () => setMode(root.dataset.mode === 'panel' ? 'float' : 'panel'));
  backButton.addEventListener('click', goBack);

  function enter(node, name) {
    if (!owner || child === node) return;
    if (child) leave(child);
    child = node;
    childSlot.append(node);
    body.hidden = true;
    childSlot.hidden = false;
    label.textContent = name;
    backButton.title = surfaceBackLabel;
    backButton.setAttribute('aria-label', backButton.title);
    schedulePlacement();
  }

  function leave(node) {
    if (child !== node) return;
    child = null;
    document.body.append(node);
    childSlot.hidden = true;
    body.hidden = false;
    label.textContent = surfaceTitle;
    backButton.title = 'Назад к свойствам';
    backButton.setAttribute('aria-label', backButton.title);
    schedulePlacement();
  }

  function goBack() {
    if (drag) endDrag();
    else if (!back()) close(true);
  }

  return { open, close, sync, goBack, enter, leave, schedulePlacement,
    get owner() { return owner; }, get child() { return child; }, get kind() { return kind; } };
}
