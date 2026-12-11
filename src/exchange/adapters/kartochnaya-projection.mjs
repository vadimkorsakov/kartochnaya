import { lineLengthFraction, lineStartFraction } from '../../core/marked-line-geometry.mjs';
import { packetRecovery } from '../recovery.mjs';
import { restoreCatalogue } from './catalogue-recovery.mjs';
import { cropFields } from '../image-crop.mjs';
import { cap, ExchangeError, fail } from '../data.mjs';
import { nativeEffect } from './kartochnaya-effects.mjs';
import { nativeGradient } from './kartochnaya-gradient.mjs';

const MiB = 1024 ** 2;
const storedLimit = 28 * MiB;
const workingLimit = 192 * MiB;
const coordLimit = 1_000_000;
const maxFaces = 128;
const percent = paint => paint.opacity * 100;
export const exchangeFontKey = ({ family, style }) => JSON.stringify([family, style]);
const diagnostic = (code, path, detail) => ({ severity: 'warning', code, path, detail });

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

function projectCanvas(slide, path, required, warn, assets, onError) {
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
      if (!onError || !(error instanceof ExchangeError)) throw error;
      onError(error);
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

export function estimateImport(decoded, archiveBytes, destinationType) {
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
    const mirrorsFirst = (destinationType ?? document.kind) === 'card' || document.slides.length > 1;
    document.slides.forEach((slide, i) => account(slide.nodes, mirrorsFirst && i === 0 ? 2 : 1));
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

// Also run after Figma export readback to catch receiving-editor limits and
// projection failures before offering the package.
/** @param {{value: any, manifest: any, usage: any}} decoded
 * @param {number} size
 * @param {(error: ExchangeError) => void} [onError]
 */
export function projectKartochnayaImport(decoded, size, onError) {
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
      canvas: projectCanvas(slide, '/documents/' + d + '/slides/' + s, required, warn, assetById, onError),
    })),
  }));
  return { documents, assets, required, warnings, estimate };
}
