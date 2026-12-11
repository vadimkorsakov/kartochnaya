import { penPathData } from '../../core/pen-path.mjs';
import { VECTOR_LIMITS } from '../vector-path.mjs';
import { recoveryWriter } from '../recovery.mjs';
import { cataloguePayload } from './catalogue-recovery.mjs';
import { normalizeHex } from '../../core/colors.mjs';
import { clamp } from '../../core/primitives.mjs';
import { analyzeProject } from '../../model/project-integrity.mjs';
import { projectTextLayer } from './kartochnaya-text.mjs';
import { projectImageLayer, materializeImages } from './kartochnaya-raster.mjs';
import { projectEffects } from './kartochnaya-effects.mjs';
import { projectGradient } from './kartochnaya-gradient.mjs';
import { projectCatalogueGeometry } from './catalogue-geometry.mjs';
import { FIGMA_EXCHANGE_LIMITS } from './figma-profile.mjs';
import {
  EXCHANGE_FORMAT, EXCHANGE_LIMITS, ExchangeError, encodeExchange, normalizeExchange, typographyEnvelope,
} from '../index.mjs';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && value.length > 0;
const reference = value => value == null || value === '' || id(value);
const boundedList = value => Array.isArray(value) && value.length <= EXCHANGE_LIMITS.nodes;
const MAX_DIAGNOSTICS = 256;

function collect() {
  const diagnostics = [];
  let failed = false, omitted = 0;
  const report = (severity, code, path, detail) => {
    failed ||= severity === 'error';
    if (diagnostics.length < MAX_DIAGNOSTICS) {
      diagnostics.push({ severity, code, path, ...(detail === undefined ? {} : { detail }) });
    } else omitted++;
  };
  return {
    error: (...args) => report('error', ...args),
    warn: (...args) => report('warning', ...args),
    failed: () => failed,
    result() {
      return omitted ? [...diagnostics, {
        severity: failed ? 'error' : 'warning', code: 'snapshot.diagnostics-omitted', path: '/document', detail: String(omitted),
      }] : diagnostics;
    },
  };
}

function selectedCanvas(snapshot, slideIndex, report, allSlides) {
  const wrapped = record(snapshot) && (Object.hasOwn(snapshot, 'format') || Object.hasOwn(snapshot, 'document'));
  const document = wrapped && snapshot.format === 'kartochnaya-v1' ? snapshot.document : wrapped ? null : snapshot;
  const path = '/document';
  if (!record(document) || !id(document.id) ||
      (document.type != null && !['card', 'template'].includes(document.type))) {
    report.error('snapshot.document', path);
    return;
  }
  const kind = document.type ?? 'template';
  if (document.slides != null && (!Array.isArray(document.slides) || document.slides.length > EXCHANGE_LIMITS.slides)) {
    report.error('snapshot.slides', path + '/slides');
    return;
  }
  const slides = document.slides ?? [];

  if (document.activeSlideIndex != null && !Number.isInteger(document.activeSlideIndex)) {
    report.error('snapshot.active-slide', path + '/activeSlideIndex');
    return;
  }
  const active = slides.length ? clamp(document.activeSlideIndex ?? 0, 0, slides.length - 1) : 0;
  const index = slideIndex ?? active;
  if (!Number.isInteger(index) || index < 0 || index >= Math.max(1, slides.length)) {
    report.error('snapshot.slide-index', path + '/slides');
    return;
  }
  const meta = slides[index];
  const canvasPath = slides.length && index !== active ? path + '/slides/' + index : path;
  if (slides.length && !record(meta)) {
    report.error('snapshot.slide', path + '/slides/' + index);
    return;
  }
  const source = index === active ? document : meta;
  const width = source.width ?? (index === active ? undefined : document.width);
  const height = source.height ?? (index === active ? undefined : document.height);
  const elements = source.elements ?? (index === active ? null : []);
  const groups = source.groups ?? [];
  if (!Number.isInteger(width) || !Number.isInteger(height) || !boundedList(elements) || !boundedList(groups) ||
      elements.length + groups.length > EXCHANGE_LIMITS.nodes) {
    report.error('snapshot.canvas', canvasPath);
    return;
  }
  if (meta?.id != null && !id(meta.id)) {
    report.error('snapshot.id', path + '/slides/' + index + '/id');
    return;
  }
  const title = document.title ?? 'Без названия';
  const name = meta?.label || (slides.length > 1 ? title + ' · ' + (index + 1) : title);
  if (typeof title !== 'string' || typeof name !== 'string') {
    report.error('snapshot.title', path + '/title');
    return;
  }
  if (slides.length > 1 && !allSlides) report.warn('snapshot.single-canvas', path + '/slides', String(index + 1) + '/' + slides.length);
  const slideId = meta?.id ?? (slides.length ? document.id + '.slide-' + (index + 1) : document.id);
  return {
    document, kind, title, name, slideId, canvasPath, width, height, elements, groups,
    background: source.background || '#ffffff', backgroundAlpha: source.backgroundAlpha,
  };
}

function guardedAlpha(value, path, report) {
  if (value == null) return 1;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    report.error('paint.alpha', path);
    return 0;
  }
  return clamp(value, 0, 100) / 100;
}

function solid(value, opacity, path, report, cssColor = false) {
  // Canvas fillStyle accepts shorthand. Background and stroke use hexAlpha
  // in the renderer, whose channel parsing expects six hexadecimal digits.
  const allowed = cssColor ? /^#(?:[\da-f]{3}|[\da-f]{6})$/i : /^#?[\da-f]{6}$/i;
  const color = typeof value === 'string' && allowed.test(value) && normalizeHex(value);
  if (!color) report.error('paint.color', path);
  return { color: color || '#000000', opacity };
}

function common(layer, path, report, name = '') {
  if (layer.name != null && typeof layer.name !== 'string') report.error('layer.name', path + '/name');
  for (const key of ['visible', 'locked']) {
    if (layer[key] != null && typeof layer[key] !== 'boolean') report.error('layer.flag', path + '/' + key);
  }
  return { id: layer.id, name: layer.name ?? name, visible: layer.visible !== false, locked: layer.locked === true };
}

function affine({ x, y, w, h, rotation = 0, flipX, flipY }) {
  // Canvas uses T(center) · R(clockwise degrees) · S(flips) · T(-size/2).
  const radians = (rotation || 0) * Math.PI / 180;
  const cosine = Math.cos(radians), sine = Math.sin(radians);
  const sx = flipX ? -1 : 1, sy = flipY ? -1 : 1;
  const a = cosine * sx || 0, b = -sine * sy || 0;
  const c = sine * sx || 0, d = cosine * sy || 0;
  return [[a, b, x + (w - a * w - b * h) / 2], [c, d, y + (h - c * w - d * h) / 2]];
}

function projectLayer(layer, path, report, fonts, textUsage, sources) {
  const { x, y, w, h, rotation, flipX, flipY } = layer;
  if (![x, y, w, h].every(Number.isFinite) || !(w >= .01 && h >= .01) ||
      (rotation != null && !Number.isFinite(rotation)) ||
      [flipX, flipY].some(value => value != null && typeof value !== 'boolean')) {
    report.error('geometry.invalid', path);
    return;
  }
  const pen = layer.type === 'path' && !layer.inkTool;
  const vector = layer.type === 'vector' || pen;
  let source = layer;
  if (pen) {
    const nodes = layer.pathNodes;
    if (!Array.isArray(nodes) || nodes.length < 2 || nodes.length >= VECTOR_LIMITS.commands ||
        nodes.some(node => !node || ![node.x, node.y, node.inX ?? node.x, node.inY ?? node.y,
          node.outX ?? node.x, node.outY ?? node.y].every(Number.isFinite))) {
      report.error('layer.vector', path + '/pathNodes');
      return;
    }
    source = {...layer, pathNodes:undefined, vectorD:penPathData(nodes, layer.pathClosed, 100)};
  }
  const geometry = vector ? projectCatalogueGeometry(source, path, report, textUsage) : layer;
  if (!geometry) return;
  const { type } = geometry;
  const raster = sources && type === 'raster';
  const photo = sources && type === 'image';
  // The actual editor stores ellipses (even non-circular ones) as 'circle'.
  // The legacy alias falls through to a rectangle in today's painter.
  if (!raster && !photo && !['rect', 'circle', 'text', 'vector', 'line'].includes(type)) {
    const code = type === 'ellipse' ? 'layer.legacy-ellipse' : 'layer.unsupported';
    report.error(code, path + '/type', typeof type === 'string' ? type.slice(0, 100) : undefined);
  }
  if (!vector && (layer.vectorD || layer.vectorParts?.length || layer.vectorId || layer.pathNodes?.length || layer.inkTool)) {
    report.error('layer.vector', path);
  }
  if (layer.layerMaskSrc || layer.clipped || layer.clipBaseId || layer.pathBoundary?.sourceId || layer.erasePaths?.length) {
    report.error('layer.mask-or-link', path);
  }
  const effectShape = ['rect', 'circle', 'vector'].includes(type);
  if (layer.isFxRegion || layer.mobileGlow || layer.mobileBackground || layer.mobileArcRadius ||
      (layer.effects != null && (!Array.isArray(layer.effects) || (!effectShape && layer.effects.some(effect => effect?.enabled !== false))))) {
    report.error('layer.effects', path);
  }
  if (layer.blendMode && layer.blendMode !== 'normal' && layer.blendMode !== 'source-over') {
    report.error('layer.blend', path + '/blendMode');
  }
  const paint = type === 'line' || pen && !layer.pathClosed ? 'none' : layer.fillType ?? 'solid';
  const imagePaint = raster || sources && !geometry.quadraticCorners &&
    paint === 'image' && (photo || type === 'rect' || type === 'circle' || type === 'vector');
  const gradient = paint === 'gradient' && ['rect', 'circle', 'vector', 'text'].includes(type);
  if (!imagePaint && !gradient && paint !== 'solid' && paint !== 'none') report.error('paint.unsupported', path + '/fillType');

  if (type === 'circle' && Math.min(geometry.w, geometry.h) < 2) {
    report.error('geometry.minimum-ellipse', path, 'Canvas radius floor is 1 px');
  }

  const opacity = guardedAlpha(layer.opacity, path + '/opacity', report);
  const transform = affine(layer);
  if (vector) {
    // Translate the contour's origin in layer coordinates, retaining the
    // rotation and reflection about the original layer frame.
    for (const axis of transform) {
      const [a, b] = axis;
      axis[2] += a * geometry.dx + b * geometry.dy;
      if (geometry.direction) {
        const [u, v] = geometry.direction;
        axis[0] = a * u + b * v;
        axis[1] = -a * v + b * u;
      }
    }
  }
  const result = {
    ...common(layer, path, report), kind: type === 'circle' ? 'ellipse' : photo || raster || type === 'rect' ? 'rect' : type,
    w: geometry.w, h: geometry.h, transform, opacity,
  };
  if (geometry.vector) result.vector = geometry.vector;
  if (geometry.markers && layer.strokeWidth > 0) result.markers = geometry.markers;
  if (vector) result.visible = layer.visible === true;
  if (gradient) {
    result.gradient = projectGradient(layer, geometry, guardedAlpha(layer.fillOpacity, path + '/fillOpacity', report), path, report);
  }
  if (type === 'text') {
    const recovery = {};
    const text = projectTextLayer(layer, path, report, fonts, textUsage, (style, at) =>
      solid(style.textColor, guardedAlpha(style.fillOpacity, at + '/fillOpacity', report), at + '/textColor', report, true), recovery);
    // paintElement skips a layer unless the saved visibility flag is true.
    if (!text) return;
    const node = { ...result, visible: layer.visible === true, text };
    if (layer.exchangeAutoFit === true && text.value) recovery.autoFit = true;
    if (Object.keys(recovery).length) {
      const accepted = textUsage.writeRecovery(node, recovery);
      if (accepted.length !== Object.keys(recovery).length) report.warn('text.recovery-budget', path);
    }
    return node;
  }
  if (imagePaint) {
    result.visible = layer.visible === true;
    const imageOpacity = raster ? 1 : guardedAlpha(layer.fillOpacity, path + '/fillOpacity', report);
    projectImageLayer(layer, result, geometry, imageOpacity, path, report, sources);
    if (raster) return result; // The raster painter stretches pixels and skips shape fills, corners and strokes.
  } else if (paint === 'solid') {
    result.fill = solid(layer.fill || '#eeeeee', guardedAlpha(layer.fillOpacity, path + '/fillOpacity', report),
      path + '/fill', report, true);
  }
  const width = layer.strokeWidth ?? 0;
  if (!Number.isFinite(width) || width < 0) report.error('geometry.stroke-width', path + '/strokeWidth');
  if (width > 0) {
    const style = layer.strokeStyle ?? 'solid';
    const join = layer.strokeJoin ?? (vector ? 'round' : 'miter');
    const cap = style === 'dotted' ? 'round' : layer.strokeCap ?? (type === 'line' ? 'round' : 'butt');
    const profile = layer.strokeDashProfile ?? (vector ? 'vector' : 'shape');
    if (!['solid', 'dashed', 'dotted'].includes(style)) report.error('paint.stroke-style', path + '/strokeStyle');
    if (!['miter', 'round', 'bevel'].includes(join)) report.error('paint.stroke-join', path + '/strokeJoin');
    if (!['butt', 'round', 'square'].includes(cap)) report.error('paint.stroke-cap', path + '/strokeCap');
    if (!['shape', 'vector'].includes(profile)) report.error('paint.stroke-style', path + '/strokeDashProfile');
    result.stroke = {
      ...solid(layer.stroke || (vector ? '#111111' : '#ffffff'),
        guardedAlpha(layer.strokeOpacity, path + '/strokeOpacity', report), path + '/stroke', report),
      width,
      ...(join !== 'miter' && { join: join.toUpperCase() }),
      ...(cap !== 'butt' && { cap: cap.toUpperCase() }),
      ...(style !== 'solid' && { dash: style.toUpperCase(), dashProfile: profile.toUpperCase() }),
    };
    if (opacity > 0 && opacity < 1 && (result.fill ?? result.gradient)?.opacity > 0 && result.stroke.opacity > 0) {
      report.warn('paint.opacity-overlap', path);
    }
  }
  if ((type === 'rect' || photo) && geometry.corner != null) {
    if (!Number.isFinite(geometry.corner)) report.error('geometry.corner', path + '/corner');
    else result.corner = clamp(geometry.corner, 0, Math.min(geometry.w, geometry.h) / 2);
    if (type === 'rect' && result.corner > 0 && geometry.quadraticCorners) result.quadraticCorners = geometry.quadraticCorners;
  }
  if (imagePaint && opacity > 0 && opacity < 1 && result.stroke?.opacity > 0) {
    report.warn('paint.opacity-overlap', path);
  }
  if (effectShape && Array.isArray(layer.effects) && layer.effects.length) {
    const effects = projectEffects(layer.effects, result, path, report);
    if (effects.length === 1) result.effect = effects[0];
    else if (effects.length > 1) result.effects = effects;
  }
  if (vector) textUsage.writeRecovery(result, { shape: cataloguePayload(layer) });
  return result;
}

function groupTree(elements, groups, path, report, fonts, sources, textUsage) {
  const root = [];
  const byGroup = new Map(), ids = new Set();
  const reserve = (entry, at) => {
    if (!record(entry) || !id(entry.id)) report.error('graph.invalid-id', at + '/id');
    else if (ids.has(entry.id)) report.error('graph.duplicate-id', at + '/id');
    else { ids.add(entry.id); return true; }
    return false;
  };
  function addGroup(group, at) {
    if (!reserve(group, at)) return;
    if (!reference(group.parentId)) report.error('group.invalid-parent', at + '/parentId');
    byGroup.set(group.id, {
      node: { ...common(group, at, report, 'Группа'), kind: 'group', children: [] },
      parent: group.parentId || null, path: at, first: -1, last: -1, count: 0,
    });
  }
  groups.forEach((group, i) => addGroup(group, path + '/groups/' + i));
  const layers = [];
  for (const [i, layer] of elements.entries()) {
    const at = path + '/elements/' + i;
    if (!reserve(layer, at)) continue;
    if (!reference(layer.groupId)) report.error('group.invalid-reference', at + '/groupId');
    else if (layer.groupId && !byGroup.has(layer.groupId)) {
      // Current ensureGroupData reconstructs this historical named folder on open.
      if (typeof layer.groupLabel === 'string' && layer.groupLabel) {
        addGroup({ id: layer.groupId, name: layer.groupLabel }, at + '/groupId');
        report.warn('group.legacy-label', at + '/groupId');
      } else report.error('group.missing', at + '/groupId');
    }
    const node = projectLayer(layer, at, report, fonts, textUsage, sources);
    if (node) layers.push({ node, groupId: layer.groupId || null, index: i });
  }
  if (byGroup.size + layers.length > (sources ? FIGMA_EXCHANGE_LIMITS.nodes : EXCHANGE_LIMITS.nodes)) report.error('graph.node-budget', path);

  for (const group of byGroup.values()) {
    let next = group.node.id;
    const visited = new Set();
    while (next !== null) {
      if (visited.has(next) || visited.size >= EXCHANGE_LIMITS.groupDepth) {
        report.error(visited.has(next) ? 'group.cycle' : 'group.depth', group.path);
        break;
      }
      const entry = byGroup.get(next);
      if (!entry) {
        report.error('group.missing-parent', group.path + '/parentId');
        break;
      }
      visited.add(next);
      next = entry.parent;
    }
  }
  if (report.failed()) return root;

  // Insert an ancestor when its lowest layer is first seen. Contiguous spans
  // ensure flattening the resulting IR tree reproduces the original z order.
  for (const { node, groupId, index } of layers) {
    const chain = [];
    for (let next = groupId; next !== null; next = byGroup.get(next).parent) chain.push(byGroup.get(next));
    let children = root;
    for (const group of chain.reverse()) {
      if (group.first < 0) { group.first = index; children.push(group.node); }
      group.last = index;
      group.count++;
      children = group.node.children;
    }
    children.push(node);
  }
  for (const group of byGroup.values()) {
    if (group.count === 0) report.error('group.empty', group.path);
    else if (group.last - group.first + 1 !== group.count) report.error('group.interleaved', group.path);
  }
  return root;
}

function projectSnapshot(snapshot, { createdAt, slideIndex, allSlides = false, resolveFontFace, strictFontFaces } = {}, sources) {
  const report = collect();
  const active = selectedCanvas(snapshot, slideIndex, report, allSlides);
  if (!active) return { report };
  const { document, kind, title } = active;
  const canvases = allSlides && document.slides?.length > 1
    ? document.slides.map((_, index) => selectedCanvas(snapshot, index, report, true)) : [active];
  if (report.failed()) return { report };
  const nodeLimit = sources ? FIGMA_EXCHANGE_LIMITS.nodes : EXCHANGE_LIMITS.nodes;
  if (canvases.reduce((count, canvas) => count + canvas.elements.length + canvas.groups.length, 0) > nodeLimit) {
    report.error('graph.node-budget', '/document/slides');
    return { report };
  }

  const custom = new Set();
  if (Array.isArray(snapshot.fonts)) {
    for (const font of snapshot.fonts) {
      if (typeof font?.family === 'string') custom.add(font.family.toLowerCase());
    }
  }
  const fonts = { custom, resolve: resolveFontFace, strict: strictFontFaces };
  const textUsage = { units: 0, sourceRuns: 0, runs: 0, vectorCommands: 0, writeRecovery: recoveryWriter() };
  const slides = canvases.map(canvas => {
    const { name, slideId, canvasPath, width, height, elements, groups } = canvas;
    // The tolerant editor validator is supplemented by strict graph checks.
    const model = { id: document.id, width, height, elements, groups };
    const integrity = analyzeProject({ id: 'snapshot' }, [model]);
    for (const { code, path } of integrity.errors) {
      report.error('snapshot.' + code, canvasPath, path.slice(0, 200));
    }
    const nodes = groupTree(elements, groups, canvasPath, report, fonts, sources, textUsage);
    const background = solid(canvas.background, guardedAlpha(canvas.backgroundAlpha, canvasPath + '/backgroundAlpha', report),
      canvasPath + '/background', report);
    return { id: slideId, name, width, height, background, nodes };
  });
  // The published plugin expects a multi-frame document to have kind 'card'.
  const packetKind = slides.length > 1 ? 'card' : kind;
  if (packetKind !== kind) report.warn('snapshot.template-series', '/document/slides');
  const documents = [{ id: document.id, name: title, kind: packetKind, slides }];
  return {
    report,
    value: {
      format: EXCHANGE_FORMAT, ...typographyEnvelope(documents), createdAt,
      producer: { id: 'kartochnaya', version: sources ? 'f6-ext' : 'f4a.1' }, diagnostics: report.result(),
      documents, assets: [],
    },
  };
}

function checked(snapshot, options, output) {
  const { report, value } = projectSnapshot(snapshot, options);
  if (report.failed()) return { ok: false, diagnostics: report.result() };
  try {
    const result = output(value);
    return { ok: true, ...result, diagnostics: [...report.result(), ...result.warnings] };
  } catch (error) {
    if (!(error instanceof ExchangeError)) throw error;
    return { ok: false, diagnostics: [...report.result(), error.diagnostic] };
  }
}

/** Project one current KARTOCHNAYA JSON snapshot or kartochnaya-v1 envelope. */
export function projectKartochnayaSnapshot(snapshot, options) {
  return checked(snapshot, options, normalizeExchange);
}

/** Project and encode with the repository's existing v1 core. */
export function encodeKartochnayaSnapshot(snapshot, options) {
  return checked(snapshot, options, encodeExchange);
}

/** Encode one selected canvas with bounded local raster processing. */
export async function encodeKartochnayaSnapshotWithImages(snapshot, options = {}) {
  const sources = new Map();
  const { report, value } = projectSnapshot(snapshot, options, sources);
  if (report.failed()) return { ok: false, diagnostics: report.result() };
  try {
    value.assets = await materializeImages(sources, options, report);
    const imageCapabilities = new Set(value.assets.map(asset => asset.mime === 'image/png' ? 'raster.png' : 'raster.jpeg'));
    Object.assign(value, typographyEnvelope(value.documents, [...value.requiredCapabilities, ...imageCapabilities]));
    value.diagnostics = report.result();
    const result = encodeExchange(value, { limits: FIGMA_EXCHANGE_LIMITS });
    return {
      ok: true, ...result, diagnostics: [...value.diagnostics, ...result.warnings],
      slides: value.documents[0].slides.map(({ name, width, height }) => ({ name, width, height })),
    };
  } catch (error) {
    if (!(error instanceof ExchangeError)) throw error;
    return { ok: false, diagnostics: [...report.result(), error.diagnostic] };
  }
}
