import { lineLengthFraction, lineStartFraction } from '../../core/marked-line-geometry.mjs';
import { packetRecovery } from '../recovery.mjs';
import { restoreCatalogue } from './catalogue-recovery.mjs';
import { cropFields } from '../image-crop.mjs';
import { canvasGraphIds, remapDocumentGraph } from '../../model/canvas-graph.mjs';
import { analyzeProject } from '../../model/project-integrity.mjs';
import { normalizeTypography } from '../../model/text-typography.mjs';
import { normalizeParagraphRuns } from '../../model/paragraph-style.mjs';
import { applyTextStyle, normalizeRuns, underlineDefaults } from '../../model/rich-text.mjs';
import { decodeExchange } from '../index.mjs';
import { cap, ExchangeError, fail } from '../data.mjs';
import { nativeEffect } from './kartochnaya-effects.mjs';
import { nativeGradient } from './kartochnaya-gradient.mjs';
import { FIGMA_EXCHANGE_LIMITS } from './figma-profile.mjs';

const MiB = 1024 ** 2;
const storedLimit = 28 * MiB;
const workingLimit = 192 * MiB;
const coordLimit = 1_000_000;
const maxFaces = 128;
const plans = new WeakMap();
const percent = paint => paint.opacity * 100;
export const slideFields = Object.freeze(['width', 'height', 'background', 'backgroundAlpha', 'palette', 'rulers', 'groups', 'elements']);
export const exchangeFontKey = ({ family, style }) => JSON.stringify([family, style]);
const diagnostic = (code, path, detail) => ({ severity: 'warning', code, path, detail });

function checkpoint(signal) {
  if (signal?.aborted) fail('operation.cancelled', '');
}

export function projectExchangeAffine(transform, w, h, path = '') {
  const [[a, b, tx], [c, d, ty]] = transform;
  const det = a * d - b * c;
  const epsilon = 1e-5;
  if (![a, b, c, d, tx, ty, w, h].every(Number.isFinite) || w <= 0 || h <= 0 ||
      Math.abs(a * a + c * c - 1) >= epsilon || Math.abs(b * b + d * d - 1) >= epsilon ||
      Math.abs(a * b + c * d) >= epsilon || Math.abs(Math.abs(det) - 1) >= epsilon) {
    fail('import.affine', path);
  }
  const theta = Math.atan2(c, a);
  const x = tx + (a * w + b * h - w) / 2, y = ty + (c * w + d * h - h) / 2;
  const flipY = det < 0, sign = flipY ? -1 : 1;
  const cos = Math.cos(theta), sin = Math.sin(theta);
  for (const [u, v] of [[0, 0], [w, 0], [0, h], [w, h], [w / 2, h / 2]]) {
    const px = a * u + b * v + tx, py = c * u + d * v + ty;
    const rx = x + w / 2 + cos * (u - w / 2) - sign * sin * (v - h / 2);
    const ry = y + h / 2 + sin * (u - w / 2) + sign * cos * (v - h / 2);
    if (Math.max(Math.abs(px), Math.abs(py), Math.abs(x), Math.abs(y)) > coordLimit) fail('import.coordinates', path);
    if (Math.hypot(px - rx, py - ry) > .02) fail('import.affine-projection', path);
  }
  return { x, y, w, h, rotation: theta * 180 / Math.PI, flipX: false, flipY };
}

function nativeText(text, faces, recovery) {
  const styleOf = style => ({
    ...faces.get(exchangeFontKey(style.font)),
    fontSize: style.size,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    textColor: style.fill?.color ?? '#000000',
    fillOpacity: style.fill ? percent(style.fill) : 0,
    underline: style.decoration === 'UNDERLINE',
    strikethrough: style.decoration === 'STRIKETHROUGH',
    textCase: (style.textCase ?? 'ORIGINAL').toLowerCase(),
    underlineDetails: {
      style: style.underline?.pattern?.toLowerCase() ?? 'solid',
      thickness: style.underline?.thickness ?? 'auto',
      offset: style.underline?.offset ?? 'auto',
      color: style.underline?.color?.color ?? 'inherit',
      opacity: style.underline?.color ? percent(style.underline.color) : 'inherit',
    },
  });
  const base = styleOf(text.base);
  const sameUnderline = (a, b) => Object.keys(underlineDefaults).every(key => a[key] === b[key]);
  const runs = text.runs.map(({ start, end, ...style }) => {
    const patch = {};
    for (const [key, value] of Object.entries(styleOf(style))) {
      if (key === 'underlineDetails' ? !sameUnderline(value, base[key]) : value !== base[key]) patch[key] = value;
    }
    return { start, end, style: patch };
  });
  const textRuns = normalizeRuns(text.value, runs, base);
  if (sameUnderline(base.underlineDetails, underlineDefaults)) delete base.underlineDetails;
  const paragraphRuns = normalizeParagraphRuns(text.value, text.paragraphs?.map(({ start, end, list }) => ({
    start, end, style: { listKind: list === 'ORDERED' ? 'ordered' : 'bullet' },
  })));
  let native = {
    ...base, fillType: 'solid', text: text.value, autoFontSize: recovery?.autoFit === true,
    textAlign: ({ LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFIED: 'justify' })[text.align],
    verticalAlign: ({ TOP: 'top', CENTER: 'middle', BOTTOM: 'bottom' })[text.vertical],
    ...(text.clip && { exchangeTextClip: true }),
    ...(textRuns.length && { textRuns }),
    ...(textRuns.some(run => run.style.fontSize !== undefined) && { textRunsBaseFontSize: base.fontSize }),
    ...(paragraphRuns.length && { paragraphRuns }),
  };
  if (recovery?.typography) native.typography = normalizeTypography(recovery.typography);
  if (recovery?.paragraphs) native.paragraphRuns = normalizeParagraphRuns(text.value, recovery.paragraphs);
  for (const [facet, style] of [['baseline', 'baselineShift'], ['textCase', 'textCase']]) {
    const ranges = recovery?.[facet];
    if (!ranges || ranges.some(([start, end], i) => end > text.value.length || i > 0 && start < ranges[i - 1][1])) continue;
    for (const [start, end, value] of ranges) native = applyTextStyle(native, start, end, { [style]: value }, { preserveOverrides: true });
  }
  return native;
}

function inspectText(text, path, required, warn) {
  if (text.paragraphs?.length) warn('import.list-markers', path + '/paragraphs');
  if (!text.clip && text.value) warn('import.text-fixed-box', path);
  if ([text.base, ...text.runs].some(style => style.lineHeight === 'auto')) warn('import.text-auto-metrics', path);
  for (const [index, style] of [text.base, ...text.runs].entries()) {
    const at = index === 0 ? path + '/base' : path + '/runs/' + (index - 1);
    if (style.textCase !== 'ORIGINAL' && /[^\x00-\x7f\u0400-\u045f]/u.test(
      text.value.slice(style.start ?? 0, style.end ?? text.value.length).replace(/[^\p{Cased}]/gu, '')
    )) fail('import.text-case', at + '/textCase');
    const key = exchangeFontKey(style.font);
    if (!required.has(key)) required.set(key, { ...style.font, path: at + '/font' });
    cap(required.size, maxFaces, at, 'fontFaces');
  }
}

function projectCanvas(slide, path, required, warn, assets) {
  if (slide.width > 5000 || slide.height > 5000) fail('import.canvas-size', path);
  const groups = [], elements = [];
  function visit(item, at, parentId) {
    try {
      project(item, at, parentId);
    } catch (error) {
      if (error instanceof ExchangeError && !error.diagnostic.layerName) {
        error.diagnostic.layerName = item.name || undefined;
        error.diagnostic.layerType = item.kind;
      }
      throw error;
    }
  }
  function project(item, at, parentId) {
    const common = { id: item.id, name: item.name, visible: item.visible, locked: item.locked };
    if (item.extensions?.kartochnaya?.clipBaseHint || item.extensions?.kartochnaya?.boundarySourceHint) {
      warn('import.source-hint', at);
    }
    if (item.kind === 'group') {
      groups.push({ ...common, parentId });
      item.children.forEach((child, i) => visit(child, at + '/children/' + i, item.id));
      return;
    }
    const line = item.kind === 'line';
    // The editor selects a line through a nonzero rectangle. Its path runs
    // through the middle while the packet and Figma use a zero-height axis.
    const lineHeight = item.markers?.height ?? 1;
    const lineWidth = item.markers ? item.w / lineLengthFraction : item.w;
    const transform = line ? item.transform.map(([a, b, t]) =>
      [a, b, t - b * lineHeight / 2 - (item.markers ? a * lineWidth * lineStartFraction : 0)]) : item.transform;
    const geometry = projectExchangeAffine(transform, lineWidth, line ? lineHeight : item.h, at + '/transform');
    const base = { ...common, ...geometry, groupId: parentId, opacity: item.opacity * 100 };
    const recovery = packetRecovery(item);
    if (item.kind === 'text') {
      inspectText(item.text, at + '/text', required, warn);
      elements.push({ ...base, type: 'text', exchangeText: item.text, exchangeGradient: item.gradient, exchangeRecovery: recovery });
      return;
    }
    if (item.kind === 'ellipse' && Math.min(item.w, item.h) < 2) fail('import.ellipse-size', at);
    if (item.image && item.fill) fail('import.image-paint', at + '/image');
    const crop = item.image?.mode === 'CROP' && cropFields(item.image.transform, item.w, item.h, assets.get(item.image.id));
    if (item.image?.mode === 'CROP' && !crop) fail('image.crop-projection', at + '/image/transform');
    if (item.opacity > 0 && item.opacity < 1 && (item.image || (item.fill ?? item.gradient)?.opacity > 0) && item.stroke?.opacity > 0 && item.stroke.width > 0) {
      warn('paint.opacity-overlap', at);
    }
    let semantic = restoreCatalogue(item, recovery.shape);
    let restoredGeometry;
    if (semantic) {
      try { restoredGeometry = projectExchangeAffine(semantic.transform, semantic.fields.w, semantic.fields.h, at + '/transform'); }
      catch { semantic = undefined; }
    }
    elements.push({
      ...base, type: item.kind === 'ellipse' ? 'circle' : (line || item.kind === 'vector') ? 'vector' : item.image ? 'image' : 'rect',
      corner: item.corner ?? 0,
      ...(line && {
        vectorLine: true, vectorD: 'M 0 0 L 1 0', vectorViewBox: { x: 0, y: -.5, w: 1, h: 1 },
      }),
      ...(item.markers && {
        vectorD: 'M 7 50 L 93 50', vectorViewBox: undefined,
        vectorCapStart: item.markers.start, vectorCapEnd: item.markers.end, vectorOutlineCaps: item.markers.outline,
      }),
      ...(item.vector && {
        vectorD: item.vector.data, vectorFillRule: item.vector.winding.toLowerCase(),
        vectorViewBox: { x: 0, y: 0, w: item.w, h: item.h },
      }),
      ...(item.quadraticCorners && !semantic && { quadraticCorners: item.quadraticCorners }),
      ...(semantic && { ...restoredGeometry, ...semantic.fields, type: 'vector' }),
      fillType: item.image ? 'image' : item.fill ? 'solid' : 'none',
      ...(item.fill && { fill: item.fill.color, fillOpacity: percent(item.fill) }),
      ...(item.gradient && nativeGradient(item.gradient)),
      ...(item.effects || item.effect ? { effects: (item.effects ?? [item.effect]).map(nativeEffect) } : {}),
      ...(item.stroke && {
        stroke: item.stroke.color, strokeOpacity: percent(item.stroke), strokeWidth: item.stroke.width,
        strokeStyle: item.stroke.dash?.toLowerCase() ?? 'solid',
        strokeJoin: item.stroke.join?.toLowerCase() ?? 'miter',
        strokeCap: item.stroke.cap?.toLowerCase() ?? 'butt',
        ...(item.stroke.dashProfile && { strokeDashProfile: item.stroke.dashProfile.toLowerCase() }),
      }),
      ...(item.image && {
        imageAssetId: item.image.id, imageFit: item.image.mode.toLowerCase(),
        fillOpacity: (item.image.opacity ?? 1) * 100,
        ...(crop || { cropX: 0, cropY: 0, cropZoom: 1, cropRotation: 0 }),
      }),
    });
  }
  slide.nodes.forEach((node, i) => visit(node, path + '/nodes/' + i, null));
  return {
    width: slide.width, height: slide.height, background: slide.background?.color ?? '#ffffff',
    backgroundAlpha: slide.background ? percent(slide.background) : 0,
    palette: [], rulers: [], groups, elements,
  };
}

function estimateImport(decoded, archiveBytes) {
  const assets = new Map(decoded.value.assets.map(asset => [asset.id, asset]));
  const dataUrlLength = asset => asset.mime.length + 13 + 4 * Math.ceil(asset.bytes.length / 3);
  let embedded = 0, rgbaBytes = 0, maxRaster = 0;
  let jsonBytes = 3 * decoded.manifest.documents.reduce((sum, item) => sum + item.bytes, 0);
  // Projected shape records have additional editor defaults. Account for the active mirror too.
  jsonBytes += decoded.usage.nodes * 720 + decoded.usage.runs * 360;
  function account(nodes, factor) {
    for (const node of nodes) {
      if (node.kind === 'group') account(node.children, factor);
      if (node.image) embedded += dataUrlLength(assets.get(node.image.id)) * factor;
    }
  }
  for (const document of decoded.value.documents) {
    document.slides.forEach((slide, i) => account(slide.nodes, document.kind === 'card' && i === 0 ? 2 : 1));
  }
  for (const asset of assets.values()) {
    const pixels = asset.width * asset.height * 4;
    rgbaBytes += pixels;
    maxRaster = Math.max(maxRaster, pixels * 2);
  }
  const storedBytes = jsonBytes + embedded;
  const workingBytes = archiveBytes * 2 + decoded.usage.assetBytes + rgbaBytes + maxRaster + 4 * storedBytes;
  cap(storedBytes, storedLimit, '/documents', 'editorStoredBytes');
  cap(workingBytes, workingLimit, '/assets', 'editorWorkingBytes');
  return { archiveBytes, storedBytes, workingBytes, rgbaBytes };
}

export async function planKartochnayaImport(input, { signal, validatePixels, progress = () => {} } = {}) {
  checkpoint(signal);
  const size = input?.size ?? input?.byteLength;
  if (!Number.isSafeInteger(size) || size <= 0) fail('import.file', '/zip');
  cap(size, FIGMA_EXCHANGE_LIMITS.archiveBytes, '/zip', 'archiveBytes');
  progress('read');
  const bytes = typeof input.arrayBuffer === 'function' ? new Uint8Array(await input.arrayBuffer()) : input;
  checkpoint(signal);
  if (bytes.byteLength !== size) fail('import.file-size', '/zip');
  const decoded = decodeExchange(bytes, { limits: FIGMA_EXCHANGE_LIMITS });
  const estimate = estimateImport(decoded, size);
  const warnings = [...decoded.value.diagnostics, ...decoded.warnings];
  const required = new Map();
  const warn = (code, path) => {
    if (warnings.length < 176) warnings.push(diagnostic(code, path));
    else if (warnings.length === 176) warnings.push(diagnostic('import.more-warnings', '/documents'));
  };
  const assets = decoded.value.assets;
  const assetById = new Map(assets.map(asset => [asset.id, asset]));
  const documents = decoded.value.documents.map((doc, d) => ({
    title: doc.name, type: doc.kind, slides: doc.slides.map((slide, s) => ({
      label: slide.name,
      canvas: projectCanvas(slide, '/documents/' + d + '/slides/' + s, required, warn, assetById),
    })),
  }));
  const sourceIds = new Set(decoded.value.documents.flatMap(doc => [
    doc.id, ...doc.slides.map(slide => slide.id),
  ]));
  for (const doc of documents) for (const { canvas } of doc.slides) {
    for (const id of canvasGraphIds(canvas)) sourceIds.add(id);
  }
  for (const [index, asset] of assets.entries()) {
    const path = '/assets/' + index;
    if (typeof validatePixels !== 'function') fail('image.decoder', path);
    progress('pixels', index + 1, assets.length);
    await validatePixels(asset, { signal, path });
    checkpoint(signal);
  }
  const plan = {
    documents: documents.map(({ title, type, slides }) => ({
      title, type, slides: slides.map(({ label, canvas: { width, height } }) => ({ label, width, height })),
    })),
    diagnostics: warnings, estimate, requiredFonts: [...required.values()].map(font => ({ ...font })),
  };
  plans.set(plan, { documents, assets, required, sourceIds });
  return plan;
}

const base64 = new TextEncoder().encode('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/');
const ascii = new TextDecoder();
function dataUrl({ bytes, mime }) {
  const prefix = 'data:' + mime + ';base64,';
  if (typeof bytes.toBase64 === 'function') return prefix + bytes.toBase64();
  const encoded = new Uint8Array(4 * Math.ceil(bytes.length / 3));
  let j = 0;
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    encoded[j++] = base64[n >>> 18];
    encoded[j++] = base64[(n >>> 12) & 63];
    encoded[j++] = i + 1 < bytes.length ? base64[(n >>> 6) & 63] : 61;
    encoded[j++] = i + 2 < bytes.length ? base64[n & 63] : 61;
  }
  return prefix + ascii.decode(encoded);
}

function assertGraph(documents, projectId, reserved) {
  const report = analyzeProject({ id: projectId }, documents);
  const issue = report.errors[0] ?? report.warnings[0];
  if (issue) fail('import.staging-graph', issue.path, issue.code);
  const ids = new Set(reserved);
  function fresh(id) {
    if (ids.has(id)) fail('import.staging-id', '/documents');
    ids.add(id);
  }
  function checkCanvas(canvas) {
    const groups = new Map(canvas.groups.map(group => [group.id, group]));
    for (const group of canvas.groups) {
      fresh(group.id);
      const seen = new Set([group.id]);
      for (let parent = group.parentId; parent; parent = groups.get(parent).parentId) {
        if (seen.has(parent)) fail('import.staging-cycle', '/documents');
        seen.add(parent);
      }
    }
    for (const element of canvas.elements) fresh(element.id);
  }
  for (const document of documents) {
    fresh(document.id);
    if (document.type === 'template') {
      checkCanvas(document);
      continue;
    }
    for (const slide of document.slides) { fresh(slide.id); checkCanvas(slide); }
    const active = document.slides[document.activeSlideIndex];
    for (const key of slideFields) {
      if (JSON.stringify(active[key]) !== JSON.stringify(document[key])) fail('import.staging-mirror', '/documents');
    }
  }
}

export async function stageKartochnayaDocuments(plan, {
  projectId, generateId, reservedIds = [], faces = new Map(), now = Date.now(), signal, progress = () => {},
} = {}) {
  const source = plans.get(plan);
  if (!source || typeof projectId !== 'string' || !projectId || typeof generateId !== 'function') fail('import.staging-options', '/documents');
  checkpoint(signal);
  const resolved = new Map();
  for (const [key, face] of source.required) {
    const value = faces.get(key);
    if (!value || typeof value.family !== 'string' || !value.family || !/^\d{3}$/.test(String(value.weight)) ||
        !['normal', 'italic'].includes(value.style)) fail('import.font-missing', face.path, face.family + ' / ' + face.style);
    resolved.set(key, { fontFamily: value.family, fontWeight: String(value.weight), fontStyle: value.style });
  }
  const unavailable = [...reservedIds, ...source.sourceIds, projectId];
  const reserved = new Set(unavailable);
  const docs = source.documents.map(({ title, type, slides }, index) => {
    const staged = slides.map(({ label, canvas }, s) => ({
      ...canvas, id: 'exchange-slide-' + s, label, createdAt: now,
      elements: canvas.elements.map(({ exchangeText, exchangeGradient, exchangeRecovery, ...element }) => exchangeText ?
        { ...element, ...nativeText(exchangeText, resolved, exchangeRecovery), ...(exchangeGradient && nativeGradient(exchangeGradient)) } : element),
    }));
    const root = Object.fromEntries(slideFields.map(key => [key, staged[0][key]]));
    const localId = 'exchange-document-' + index;
    const draft = { ...root, id: localId, projectId, title: title || 'Без названия', type, createdAt: now, updatedAt: now };
    if (type === 'card') Object.assign(draft, { hasCustomName: true, activeSlideIndex: 0, slides: staged });
    const preliminary = analyzeProject({ id: projectId }, [draft]);
    const problem = preliminary.errors[0] ?? preliminary.warnings[0];
    if (problem) fail('import.staging-graph', problem.path, problem.code);
    const mapped = remapDocumentGraph(draft, generateId, { reservedIds: [...reserved] });
    for (const id of canvasGraphIds(mapped)) reserved.add(id);
    return mapped;
  });
  // Verify mirrors and links before adding large strings, which share one URL per SHA-256.
  assertGraph(docs, projectId, unavailable);
  const urls = new Map();
  for (const [index, asset] of source.assets.entries()) {
    progress('stage', index + 1, source.assets.length);
    await new Promise(resolve => setTimeout(resolve, 0));
    checkpoint(signal);
    urls.set(asset.id, dataUrl(asset));
  }
  for (const doc of docs) for (const canvas of [doc, ...(doc.slides ?? [])]) {
    for (const element of canvas.elements) if (element.imageAssetId) {
      element.imageSrc = urls.get(element.imageAssetId);
      delete element.imageAssetId;
      if (!element.imageSrc) fail('import.staging-asset', '/assets');
    }
  }
  return docs;
}
