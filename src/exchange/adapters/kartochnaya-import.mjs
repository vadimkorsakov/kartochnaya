import { canvasGraphIds, remapDocumentGraph } from '../../model/canvas-graph.mjs';
import { analyzeProject } from '../../model/project-integrity.mjs';
import { normalizeTypography } from '../../model/text-typography.mjs';
import { normalizeParagraphRuns } from '../../model/paragraph-style.mjs';
import { applyTextStyle, normalizeRuns, underlineDefaults } from '../../model/rich-text.mjs';
import { decodeExchange } from '../index.mjs';
import { FIGMA_EXCHANGE_LIMITS } from './figma-profile.mjs';
import { nativeGradient } from './kartochnaya-gradient.mjs';
import { cap, fail } from '../data.mjs';
import { estimateImport, exchangeFontKey, projectKartochnayaImport } from './kartochnaya-projection.mjs';
export { exchangeFontKey, projectExchangeAffine } from './kartochnaya-projection.mjs';

const plans = new WeakMap();
const percent = paint => paint.opacity * 100;
export const slideFields = Object.freeze(['width', 'height', 'background', 'backgroundAlpha', 'palette', 'rulers', 'groups', 'elements']);

function checkpoint(signal) {
  if (signal?.aborted) fail('operation.cancelled', '');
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
  const { documents, assets, required, warnings, estimate } = projectKartochnayaImport(decoded, size);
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
  plans.set(plan, { documents, assets, required, sourceIds, decoded });
  return plan;
}

export function estimateKartochnayaDestination(plan, destinationType) {
  if (destinationType === undefined) return plan.estimate;
  if (!['card', 'template'].includes(destinationType)) fail('import.destination', '/documents');
  return estimateImport(plans.get(plan).decoded, plan.estimate.archiveBytes, destinationType);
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
  projectId, destinationType, generateId, reservedIds = [], faces = new Map(), now = Date.now(), signal, progress = () => {},
} = {}) {
  const source = plans.get(plan);
  if (!source || typeof projectId !== 'string' || !projectId || typeof generateId !== 'function') fail('import.staging-options', '/documents');
  checkpoint(signal);
  estimateKartochnayaDestination(plan, destinationType);
  const resolved = new Map();
  for (const [key, face] of source.required) {
    const value = faces.get(key);
    if (!value || typeof value.family !== 'string' || !value.family || !/^\d{3}$/.test(String(value.weight)) ||
        !['normal', 'italic'].includes(value.style)) fail('import.font-missing', face.path, face.family + ' / ' + face.style);
    resolved.set(key, { fontFamily: value.family, fontWeight: String(value.weight), fontStyle: value.style });
  }
  const unavailable = [...reservedIds, ...source.sourceIds, projectId];
  const reserved = new Set(unavailable);
  // Templates own one canvas. Convert a series into one template per slide
  // and stage the entire batch for the same atomic write.
  const targets = source.documents.flatMap(({ title, type, slides }) => {
    const target = destinationType ?? type;
    if (target === 'card' || slides.length === 1) return [{ title, type: target, slides }];
    return slides.map((slide, index) => ({
      title: (title || 'Без названия') + ` · ${index + 1}. ${slide.label || 'Холст'}`,
      type: target, slides: [slide],
    }));
  });
  const docs = targets.map(({ title, type, slides }, index) => {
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
