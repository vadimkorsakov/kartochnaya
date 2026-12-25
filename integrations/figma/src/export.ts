import { exchangeDownloadName } from '../../../src/core/download-name.mjs';
import { markerHint } from './marked-line.ts';
import { recoveryWriter } from '../../../src/exchange/recovery.mjs';
import { recoverNative } from './recovery.ts';
import { activeEffects, hasVisibleEffects, readEffects, supportsEffects } from './effects.ts';
import { projectKartochnayaImport } from '../../../src/exchange/adapters/kartochnaya-projection.mjs';
import { cropFields } from '../../../src/exchange/image-crop.mjs';
import { utf8Encode } from '../../../src/exchange/data.mjs';
import { readStroke } from './stroke.ts';
import { colorHex, gradientInBox, isGradientPaint, readGradient } from './gradient.ts';
import {
  readArcEllipse, readBooleanOperation, readMixedCornersRect, readParametricVector, readTinyEllipse,
  readVectorShape, samePaints, type VectorBox,
} from './vector.ts';
import { EXCHANGE_FORMAT, EXCHANGE_LIMITS, createExchangeEncoder, decodeExchange, typographyEnvelope } from '../../../src/exchange/index.mjs';
import { VECTOR_LIMITS } from '../../../src/exchange/vector-path.mjs';
import type { NormalizeRaster } from './raster-transport.ts';
import { inspectStaticGif } from '../../../src/exchange/gif.mjs';
import { inspectWebP } from '../../../src/exchange/webp.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import {
  asDiagnostic, checkpoint, GateError, inverse, multiply, normalizeRigid, rigid,
  SERIES_FRAME, TEMPLATE_FRAME,
  type AbortSignal, type Diagnostic, type Document, type ImageRef, type Matrix, type Node, type Shape, type Solid, type Text, type TextStyle,
} from './model.ts';
import { exportFontChecks } from './fonts.ts';
import { CLIP_TEXT_BOX, clipChild } from './text-box.ts';
import { readLists } from './lists.ts';
import { decodeRaster } from './raster.ts';
import type { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { LIMITS, PNG_BYTES, sha256Hex } from './protocol.ts';
import { tick } from './preflight.ts';
import { readQuadraticRectangle } from './quadratic-rectangle.ts';

const reject = (path: string, detail?: string): never => { throw new GateError('export.unsupported', path, detail); };

export type RasterFallbackCandidate = {
  nodeId: string;
  path: string;
  layerName: string;
  layerType: string;
  code: string;
  detail?: string;
  losesTextEditability: boolean;
};

export function fallbackConsentFingerprint(candidates: readonly RasterFallbackCandidate[]): string {
  const canonical = candidates.map(c => [
    c.nodeId, c.layerType, c.code, c.detail ?? '', c.losesTextEditability,
  ]);
  return sha256Hex(utf8Encode(JSON.stringify(canonical)));
}

export class ExportBlocked extends GateError {
  constructor(
    readonly diagnostics: Diagnostic[],
    readonly fallbackCandidates: RasterFallbackCandidate[] = [],
    readonly hasHardBlockers = true,
    readonly consentToken?: string,
  ) {
    const { code, path, detail, layerName } = diagnostics[0];
    super(code, path, detail, layerName);
  }
}

const HARD_BLOCKER_CODES = new Set([
  'export.blend', 'export.node-budget', 'export.asset-budget', 'export.text-size',
  'export.empty-group', 'export.text-clip-structure', 'export.image-missing', 'export.image-dimensions',
  'export.canvas-size', 'export.selection', 'export.series-template', 'export.font-descriptor',
  'export.png-selection', 'export.png-budget', 'export.png-format', 'operation.cancelled',
  'export.fallback-budget', 'export.hidden-layer', 'export.stale-state',
]);

const DEFAULT_OT_FEATURES = new Set(['KERN', 'LIGA', 'CLIG', 'CALT']);
const rasterLimits = { ...EXCHANGE_LIMITS, ...LIMITS };

function visiblePaints(paints: readonly Paint[] | PluginAPI['mixed']): Paint[] | undefined {
  if (typeof paints === 'symbol') return undefined;
  const visible = paints.filter(paint => paint.visible !== false);
  if (visible.length > 1) return visible.filter(paint => (paint.opacity ?? 1) !== 0);
  return visible;
}

function onePaint(paints: readonly Paint[] | PluginAPI['mixed'], path: string): Paint | undefined {
  const visible = visiblePaints(paints);
  if (!visible) return reject(path, 'mixed paints');
  if (visible.length > 1 || visible.some(paint => paint.blendMode && paint.blendMode !== 'NORMAL')) {
    return reject(path, 'paint stack or blend');
  }
  return visible[0];
}

function solid(paint: Paint | undefined, path: string): Solid | undefined {
  if (!paint) return undefined;
  if (paint.type !== 'SOLID') return reject(path, paint.type);
  return { color: colorHex(paint.color), opacity: paint.opacity ?? 1 };
}

function hasVisibleStroke(node: MinimalStrokesMixin): boolean {
  if (typeof node.strokeWeight === 'number' && node.strokeWeight === 0) return false;
  const visible = visiblePaints(node.strokes);
  return visible === undefined ? node.strokes.length > 0 : visible.length > 0;
}

function isSimpleSolidStroke(node: MinimalStrokesMixin, path: string): Solid | undefined {
  if (typeof node.strokeWeight === 'number' && node.strokeWeight === 0) return undefined;
  return solid(onePaint(node.strokes, path), path);
}

const TEXT_FIELDS = [
  'fontName', 'fontSize', 'fills', 'lineHeight', 'letterSpacing', 'textDecoration', 'textCase',
  'textDecorationStyle', 'hyperlink', 'openTypeFeatures',
  'textDecorationThickness', 'textDecorationOffset', 'textDecorationColor', 'textDecorationSkipInk',
] as const;

type ExportFont = ReturnType<typeof exportFontChecks>['read'];
type ExportWarning = Diagnostic & { severity: 'warning' };
type ReportBlocker = (error: GateError, path: string, layerName?: string) => void;

function hasUnsupportedOpenTypeFeatures(features: Record<string, boolean> | undefined): boolean {
  if (!features) return false;
  return Object.entries(features).some(([tag, enabled]) => {
    const upper = tag.toUpperCase();
    if (DEFAULT_OT_FEATURES.has(upper)) return enabled === false;
    return enabled === true;
  });
}

function containsVisibleText(node: SceneNode): boolean {
  if (!node.visible) return false;
  if (node.type === 'TEXT') return node.characters.length > 0;
  if ('children' in node) return node.children.some(child => containsVisibleText(child));
  return false;
}

function containsBackgroundBlur(node: SceneNode): boolean {
  if ('effects' in node && node.effects.some(e => e.visible && e.type === 'BACKGROUND_BLUR')) return true;
  if ('children' in node) return node.children.some(child => child.visible && containsBackgroundBlur(child));
  return false;
}

function hasPassThroughBlendDescendant(node: SceneNode): boolean {
  if (!('children' in node)) return false;
  for (const child of node.children) {
    if (!child.visible) continue;
    if ('blendMode' in child && child.blendMode !== 'NORMAL' && child.blendMode !== 'PASS_THROUGH') return true;
    if ('blendMode' in child && child.blendMode === 'PASS_THROUGH' && hasPassThroughBlendDescendant(child)) return true;
  }
  return false;
}

function validRenderBounds(node: SceneNode): { x: number; y: number; width: number; height: number } | undefined {
  const bounds = 'absoluteRenderBounds' in node ? node.absoluteRenderBounds : null;
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return undefined;
  if (bounds.width < 0.01 || bounds.height < 0.01) return undefined;
  const cw = Math.ceil(bounds.width), ch = Math.ceil(bounds.height);
  if (cw > LIMITS.imageDimension || ch > LIMITS.imageDimension || cw * ch > LIMITS.imagePixels) return undefined;
  return bounds;
}

function isHardBlockerCode(code: string): boolean {
  return HARD_BLOCKER_CODES.has(code) || code.startsWith('image.');
}

function canIsolateForRaster(scene: SceneNode, isRoot: boolean, errors: Diagnostic[]): boolean {
  if (isRoot || !scene.visible || typeof scene.exportAsync !== 'function') return false;
  if (!errors.length) return false;
  if (errors.some(e => isHardBlockerCode(e.code))) return false;
  if (containsBackgroundBlur(scene)) return false;
  if (hasPassThroughBlendDescendant(scene)) return false;
  // export.mask is only isolatable when the container itself starts with a mask child
  if (errors.some(e => e.code === 'export.mask')) {
    const firstVisible = (scene.type === 'GROUP' || isContainer(scene))
      ? scene.children.find(child => child.visible) : undefined;
    const isMaskContainer = Boolean(firstVisible && 'isMask' in firstVisible && firstVisible.isMask);
    if (!isMaskContainer) return false;
  }
  return Boolean(validRenderBounds(scene));
}

const clampedCorner = (r: number, w: number, h: number) =>
  Math.min(Math.max(0, Number.isFinite(r) ? r : 0), w / 2, h / 2);

function isOpaqueMaskFill(maskNode: SceneNode): boolean {
  if (!('fills' in maskNode)) return false;
  const fills = visiblePaints(maskNode.fills);
  if (!fills || !fills.length) return false;
  if (fills.some(p => p.blendMode && p.blendMode !== 'NORMAL')) return false;
  return fills.some(p => {
    if ((p.opacity ?? 1) !== 1) return false;
    if (p.type === 'SOLID') return true;
    if (p.type === 'GRADIENT_LINEAR' || p.type === 'GRADIENT_RADIAL') {
      return p.gradientStops.every(s => s.color.a === 1);
    }
    return false;
  });
}

function isClosedVectorNetwork(node: VectorNode): boolean {
  const { vertices, segments } = node.vectorNetwork;
  if (!segments.length) return false;
  const degree = new Int32Array(vertices.length);
  for (const edge of segments) {
    if (!Number.isInteger(edge.start) || !Number.isInteger(edge.end) ||
        edge.start < 0 || edge.start >= vertices.length ||
        edge.end < 0 || edge.end >= vertices.length) return false;
    degree[edge.start]++;
    degree[edge.end]++;
  }
  let hasAny = false;
  for (let i = 0; i < degree.length; i++) {
    if (degree[i] === 0) continue;
    hasAny = true;
    if (degree[i] < 2) return false;
  }
  return hasAny;
}

function maySplitIntoOverlappingLayers(node: SceneNode): boolean {
  if (!node.visible) return false;
  if (node.type === 'GROUP' || isContainer(node)) {
    if (node.children.length > 0) return true;
    if ('fills' in node) {
      const f = visiblePaints(node.fills);
      if (!f || f.length > 1) return true;
      if (f.length === 1 && 'strokes' in node && hasVisibleStroke(node)) return true;
    }
    return false;
  }
  if ('fills' in node) {
    const f = visiblePaints(node.fills);
    if (!f || f.length > 1) return true;
    if (f.length === 1 && 'strokes' in node && hasVisibleStroke(node) &&
        (node.type === 'RECTANGLE' || node.type === 'ELLIPSE') &&
        (node.strokeAlign === 'INSIDE' || node.strokeAlign === 'OUTSIDE')) return true;
  }
  if (node.type === 'VECTOR') {
    const regions = node.vectorNetwork.regions ?? [];
    if (regions.length > 1) return true;
    if (regions.length > 0 && hasVisibleStroke(node)) return true;
  }
  return false;
}

function auditSubtreeForIsolation(
  root: SceneNode,
  api: PluginAPI,
  registerValidateOnlyHash: (hash: string, path: string, layerName: string) => void,
  path: string,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  let visited = 0;
  const walk = (node: SceneNode, at: string, depth: number) => {
    if (++visited > LIMITS.nodes || depth > EXCHANGE_LIMITS.groupDepth) {
      issues.push({ code: 'export.node-budget', path: at, layerName: node.name });
      return;
    }
    if (node !== root && !node.visible) {
      issues.push({ code: 'export.hidden-layer', path: at + '/visible', detail: 'hidden descendant', layerName: node.name });
      return;
    }
    if (node !== root && 'blendMode' in node && node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') {
      issues.push({ code: 'export.blend', path: at + '/blendMode', detail: node.blendMode, layerName: node.name });
    }
    if ('effects' in node && node.effects.some(e => e.visible && e.type === 'BACKGROUND_BLUR')) {
      issues.push({ code: 'export.effect-type', path: at + '/effects', detail: 'BACKGROUND_BLUR', layerName: node.name });
    }
    if (node.type === 'GROUP' && node.children.length === 0) {
      issues.push({ code: 'export.empty-group', path: at, layerName: node.name });
    }
    if (node.type === 'FRAME' && node.getPluginData(CLIP_TEXT_BOX) === '1') {
      try {
        clipChild(node, at);
      } catch (e) {
        issues.push({ ...asDiagnostic(e), path: at, layerName: node.name });
      }
    }
    const auditImagePaints = (paints: readonly Paint[], paintAt: string) => {
      for (let i = 0; i < paints.length; i++) {
        const p = paints[i];
        if (!p || p.visible === false || p.type !== 'IMAGE' || (p.opacity ?? 1) === 0) continue;
        if (!p.imageHash || !api.getImageByHash(p.imageHash)) {
          issues.push({ code: 'export.image-missing', path: paintAt + '/' + i, layerName: node.name });
        } else {
          registerValidateOnlyHash(p.imageHash, paintAt + '/' + i, node.name);
        }
      }
    };
    if ('fills' in node && Array.isArray(node.fills)) auditImagePaints(node.fills, at + '/fills');
    if (node.type === 'VECTOR') {
      const regions = node.vectorNetwork.regions ?? [];
      for (let ri = 0; ri < regions.length; ri++) {
        const rf = regions[ri].fills;
        if (Array.isArray(rf)) auditImagePaints(rf, at + '/regions/' + ri + '/fills');
      }
    }
    if ('children' in node) {
      for (let i = 0; i < node.children.length; i++) {
        walk(node.children[i], at + '/children/' + i, depth + 1);
      }
    }
  };
  walk(root, path, 0);
  return issues;
}

function areBoundingBoxesDisjoint(children: readonly SceneNode[]): boolean {
  const boxes: { x: number; y: number; width: number; height: number }[] = [];
  for (const child of children) {
    if (!child.visible) continue;
    const box = ('absoluteRenderBounds' in child ? child.absoluteRenderBounds : null) ??
      ('absoluteBoundingBox' in child ? child.absoluteBoundingBox : null);
    if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite)) return false;
    boxes.push(box);
  }
  if (boxes.length <= 1) return true;
  const tol = 0.5;
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      const overlapX = a.x + a.width - tol > b.x && b.x + b.width - tol > a.x;
      const overlapY = a.y + a.height - tol > b.y && b.y + b.height - tol > a.y;
      if (overlapX && overlapY) return false;
    }
  }
  return true;
}

function readText(api: PluginAPI, node: TextNode, path: string, readFont: ExportFont,
  warnings: ExportWarning[], record: ReportBlocker, gradient?: GradientPaint): Text {
  const value = node.characters;
  const paragraphs = readLists(api, node, path);
  const hasMultipleParagraphs = /[\n\r\u2029]/.test(value);
  const hasPunctuation = /\p{P}/u.test(value);
  const activeTextStroke = hasVisibleStroke(node);

  const checks: [string, unknown, unknown][] = [
    ['textTruncation', node.textTruncation, 'DISABLED'],
    ['paragraphSpacing', hasMultipleParagraphs ? node.paragraphSpacing : 0, 0],
    ['paragraphIndent', node.paragraphIndent, 0],
    ['strokes', activeTextStroke ? (typeof node.strokeWeight === 'number' ? node.strokeWeight : node.strokes.length) : 0, 0],
    ['hangingPunctuation', hasPunctuation && Boolean(node.hangingPunctuation), false],
    ['hangingList', paragraphs.length > 0 && Boolean(node.hangingList), false],
    ['leadingTrim', node.leadingTrim ?? 'NONE', 'NONE'],
  ];
  for (const [field, actual, expected] of checks) {
    if (actual === expected || actual === undefined) continue;
    record(new GateError('export.unsupported', path + '/' + field, field + ' = ' + String(actual)), path, node.name);
  }
  if (node.textAutoResize !== 'NONE' && node.textAutoResize !== undefined) {
    warnings.push({ severity: 'warning', code: 'text.fixed-box', path, layerName: node.name });
  }
  const segments = textSegments(node, path);
  type Style = Pick<StyledTextSegment, 'fontName' | 'fontSize' | 'fills' | 'lineHeight' | 'letterSpacing' |
    'textDecoration' | 'textCase'> &
    Partial<Pick<StyledTextSegment, 'textDecorationStyle' | 'textDecorationColor' | 'textDecorationThickness' | 'textDecorationOffset'>>;

  const style = (data: Style, at: string, slice = ''): TextStyle => {
    const { fontName, fontSize, lineHeight, letterSpacing, textDecoration, textCase } = data;
    const font = readFont(fontName, at + '/font', node.name);
    if (textCase !== 'ORIGINAL' && textCase !== 'UPPER' && textCase !== 'LOWER') {
      return reject(at + '/textCase', 'textCase = ' + textCase);
    }
    if (textCase !== 'ORIGINAL' && /[^\x00-\x7f\u0400-\u045f]/u.test(slice.replace(/[^\p{Cased}]/gu, ''))) {
      record(new GateError('import.text-case', at + '/textCase', 'textCase = ' + textCase), at, node.name);
    }
    if (gradient && (textDecoration !== 'NONE' || !samePaints(data.fills, [gradient]))) {
      return reject(at + '/fill', 'mixed text gradients or gradient with decoration');
    }
    const fill = !gradient && solid(onePaint(data.fills, at + '/fill'), at + '/fill');
    const pattern = data.textDecorationStyle;
    const paint = data.textDecorationColor?.value;
    const color = paint && paint !== 'AUTO' && solid(onePaint([paint], path), path);
    const pixels = (metric: TextDecorationOffset | TextDecorationThickness | null | undefined, field: string, low: number, high: number) => {
      if (!metric || metric.unit === 'AUTO') return;
      const value = metric.unit === 'PIXELS' ? metric.value : metric.value * fontSize / 100;
      if (!Number.isFinite(value) || value < low || value > high) return reject(at + '/underline/' + field, String(value));
      return value;
    };
    const thickness = textDecoration === 'UNDERLINE' ? pixels(data.textDecorationThickness, 'thickness', .5, 32) : undefined;
    const offset = textDecoration === 'UNDERLINE' ? pixels(data.textDecorationOffset, 'offset', -32, 64) : undefined;
    const underline = textDecoration === 'UNDERLINE' &&
      (pattern === 'DOTTED' || pattern === 'WAVY' || color || thickness !== undefined || offset !== undefined) ? {
        ...(pattern && pattern !== 'SOLID' && { pattern }),
        ...(color && { color }),
        ...(thickness !== undefined && { thickness }),
        ...(offset !== undefined && { offset }),
      } : undefined;
    return {
      font, size: fontSize, ...(fill && { fill }),
      lineHeight: lineHeight.unit === 'AUTO' ? 'auto' : { unit: lineHeight.unit === 'PIXELS' ? 'px' : 'percent', value: lineHeight.value },
      letterSpacing: letterSpacing.unit === 'PIXELS' ? letterSpacing.value : letterSpacing.value * fontSize / 100,
      decoration: textDecoration, textCase, ...(underline && { underline }),
    };
  };
  const runs = segments.map((segment, index) => {
    const at = path + '/runs/' + index;
    const { start, end, textDecoration } = segment;
    const detail = (field: string, val: unknown) =>
      field + ' = ' + (JSON.stringify(val) ?? 'undefined').slice(0, 180) + ' · UTF-16 [' + start + ', ' + end + ')';
    const check = (field: keyof typeof segment, unsupported: boolean) => {
      if (unsupported) record(new GateError('export.unsupported', at + '/' + field, detail(field, segment[field])), at, node.name);
    };
    check('hyperlink', Boolean(segment.hyperlink));
    check('openTypeFeatures', hasUnsupportedOpenTypeFeatures(segment.openTypeFeatures as Record<string, boolean> | undefined));
    if (textDecoration === 'STRIKETHROUGH') {
      check('textDecorationThickness', !!segment.textDecorationThickness && segment.textDecorationThickness.unit !== 'AUTO');
      check('textDecorationOffset', !!segment.textDecorationOffset && segment.textDecorationOffset.unit !== 'AUTO');
      check('textDecorationStyle', !!segment.textDecorationStyle && segment.textDecorationStyle !== 'SOLID');
      check('textDecorationColor', !!segment.textDecorationColor && segment.textDecorationColor.value !== 'AUTO');
    }
    if (textDecoration !== 'NONE' && segment.textDecorationSkipInk &&
        !warnings.some(warning => warning.code === 'text.decoration-skip-ink' && warning.path.startsWith(path + '/runs/'))) {
      warnings.push({ severity: 'warning', code: 'text.decoration-skip-ink', path: at + '/textDecorationSkipInk',
        layerName: node.name, detail: detail('textDecorationSkipInk', true) });
    }
    return { start, end, ...style(segment, at, value.slice(start, end)) };
  });
  const first = segments[0];
  const base = first ? style(first, path + '/base', value.slice(first.start, first.end)) :
    typeof node.fontName !== 'symbol' && typeof node.fontSize !== 'symbol' && typeof node.fills !== 'symbol' &&
      typeof node.lineHeight !== 'symbol' && typeof node.letterSpacing !== 'symbol' &&
      typeof node.textDecoration !== 'symbol' && typeof node.textCase !== 'symbol'
      ? style({ fontName: node.fontName, fontSize: node.fontSize, fills: [...node.fills], lineHeight: node.lineHeight,
          letterSpacing: node.letterSpacing, textDecoration: node.textDecoration, textCase: node.textCase,
          textDecorationThickness: typeof node.textDecorationThickness === 'symbol' ? undefined : node.textDecorationThickness,
          textDecorationOffset: typeof node.textDecorationOffset === 'symbol' ? undefined : node.textDecorationOffset,
          textDecorationStyle: typeof node.textDecorationStyle === 'symbol' ? reject(path, 'mixed empty decoration') : node.textDecorationStyle,
          textDecorationColor: typeof node.textDecorationColor === 'symbol' ? reject(path, 'mixed empty decoration') : node.textDecorationColor }, path + '/base')
      : reject(path, 'mixed empty text');
  if (runs.length + paragraphs.length > EXCHANGE_LIMITS.runsPerLayer) throw new GateError('export.text-size', path);
  return { value, base, runs, align: node.textAlignHorizontal, vertical: node.textAlignVertical,
    ...(paragraphs.length && { paragraphs }) };
}

function textSegments(node: TextNode, path: string) {
  if (node.characters.length > EXCHANGE_LIMITS.textUnitsPerLayer) throw new GateError('export.text-size', path);
  const segments = node.getStyledTextSegments([...TEXT_FIELDS]);
  if (segments.length > EXCHANGE_LIMITS.runsPerLayer) throw new GateError('export.text-size', path);
  return segments;
}

const packetName = (name: string) => Array.from(name).slice(0, 200).join('');

function checkAppearance(node: SceneNode, path: string, record: ReportBlocker, effectsSupported = false) {
  if ('isMask' in node && node.isMask) record(new GateError('export.mask', path + '/isMask'), path, node.name);
  if ('blendMode' in node && node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') {
    record(new GateError('export.blend', path + '/blendMode', node.blendMode), path, node.name);
  }
  if (!effectsSupported && hasVisibleEffects(node)) {
    record(new GateError('export.container-effects', path + '/effects'), path, node.name);
  }
}

type Container = FrameNode | ComponentNode | InstanceNode | ComponentSetNode;
function isContainer(node: SceneNode): node is Container {
  return node.type === 'FRAME' || node.type === 'COMPONENT' || node.type === 'INSTANCE' || node.type === 'COMPONENT_SET';
}
function overflows(frame: Container) {
  const local = inverse(frame.absoluteTransform);
  let remaining = LIMITS.nodes;
  function outside(node: SceneNode, depth: number): boolean {
    if (--remaining < 0 || depth > EXCHANGE_LIMITS.groupDepth || !node.visible) return false;
    const [[a, b, x], [c, d, y]] = multiply(local, node.absoluteTransform);
    const stroke = 'strokeWeight' in node && typeof node.strokeWeight === 'number' && node.strokes.length
      ? node.strokeWeight * (node.strokeAlign === 'OUTSIDE' ? 1 : node.strokeAlign === 'CENTER' ? .5 : 0) : 0;
    const beyond = [-stroke, node.width + stroke].some(u => [-stroke, node.height + stroke].some(v =>
      a * u + b * v + x < -.01 || a * u + b * v + x > frame.width + .01 || c * u + d * v + y < -.01 || c * u + d * v + y > frame.height + .01));
    if (beyond) return true;
    if (node.type === 'GROUP' || isContainer(node) && !node.clipsContent)
      return node.children.some(child => outside(child, depth + 1));
    return false;
  }
  return frame.children.some(node => outside(node, 0));
}

function zeroNoiseFilters(filters: ImageFilters | undefined): boolean {
  if (!filters) return true;
  return Object.values(filters).every(value => !value || Math.abs(value) < 1e-6);
}

type PendingImageMeta = {
  origW: number;
  origH: number;
  paintMode: 'FILL' | 'FIT' | 'CROP';
  paintRotation?: number;
  rawTransform?: Matrix;
  box?: VectorBox;
  maskRelTransform?: Matrix;
  scene: SceneNode;
  toCanvas: Matrix;
  path: string;
};

type RasterPlaceholder = {
  id: string;
  scene: SceneNode;
  toCanvas: Matrix;
  path: string;
  code: string;
  detail?: string;
  losesTextEditability: boolean;
  inheritedOpacity: number;
  replaceAt: (replacement: Node) => void;
};

type SlotTarget = {
  scene: SceneNode;
  isRoot: boolean;
  toCanvas: Matrix;
  path: string;
  inheritedOpacity: number;
  parentList: Node[];
  slotIndex: number;
  failed?: boolean;
};

function reprojectImageMatrix(
  meta: PendingImageMeta,
  asset: { width: number; height: number },
  targetW: number,
  targetH: number,
): Matrix | undefined {
  let baseMatrix: Matrix | undefined;
  if (meta.paintMode === 'CROP') {
    baseMatrix = meta.rawTransform;
  } else if (meta.paintRotation) {
    const normRot = ((meta.paintRotation % 360) + 360) % 360;
    if (normRot !== 90 && normRot !== 180 && normRot !== 270) return undefined;
    const swapped = normRot === 90 || normRot === 270;
    const effW = swapped ? asset.height : asset.width;
    const effH = swapped ? asset.width : asset.height;
    const targetScale = meta.paintMode === 'FIT'
      ? Math.min(meta.origW / effW, meta.origH / effH)
      : Math.max(meta.origW / effW, meta.origH / effH);
    const dw = asset.width * targetScale;
    const dh = asset.height * targetScale;
    const cropRotation = normRot === 90 ? -90 : normRot === 270 ? 90 : 180;
    const rad = cropRotation * Math.PI / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const a = cos * dw, b = -sin * dh, c = sin * dw, d = cos * dh;
    baseMatrix = [
      [a / meta.origW, b / meta.origW, (meta.origW - a - b) / 2 / meta.origW],
      [c / meta.origH, d / meta.origH, (meta.origH - c - d) / 2 / meta.origH],
    ];
  } else {
    const scale = meta.paintMode === 'FIT'
      ? Math.min(meta.origW / asset.width, meta.origH / asset.height)
      : Math.max(meta.origW / asset.width, meta.origH / asset.height);
    const dw = asset.width * scale, dh = asset.height * scale;
    baseMatrix = [[dw / meta.origW, 0, (meta.origW - dw) / 2 / meta.origW], [0, dh / meta.origH, (meta.origH - dh) / 2 / meta.origH]];
  }
  if (!baseMatrix) return undefined;

  let mat = baseMatrix;
  if (meta.maskRelTransform) {
    // norm image -> photo px -> mask px -> norm mask
    const toPhotoPx: Matrix = [[meta.origW, 0, 0], [0, meta.origH, 0]];
    const fromMaskPx: Matrix = [[1 / targetW, 0, 0], [0, 1 / targetH, 0]];
    mat = multiply(fromMaskPx, multiply(meta.maskRelTransform, multiply(toPhotoPx, mat)));
  } else if (meta.box) {
    const remap: Matrix = [
      [meta.origW / meta.box.w, 0, -meta.box.x / meta.box.w],
      [0, meta.origH / meta.box.h, -meta.box.y / meta.box.h],
    ];
    mat = multiply(remap, mat);
  }
  return cropFields(mat, targetW, targetH, asset) ? mat : undefined;
}

function cornersInsideBox(localTransform: Matrix, w: number, h: number, targetW: number, targetH: number, tol = 0.5): boolean {
  const [[a, b, x], [c, d, y]] = localTransform;
  for (const u of [0, w]) {
    for (const v of [0, h]) {
      const px = a * u + b * v + x;
      const py = c * u + d * v + y;
      if (px < -tol || px > targetW + tol || py < -tol || py > targetH + tol) return false;
    }
  }
  return true;
}

export async function exportPackage(
  api: PluginAPI,
  selection: readonly SceneNode[],
  signal: AbortSignal,
  hashStats?: Sha256Stats,
  { series = false, name, normalizeRaster, rasterFallback = 'off' }: {
    series?: boolean;
    name?: string;
    normalizeRaster?: NormalizeRaster;
    rasterFallback?: 'off' | 'apply' | { approvedFingerprint: string };
  } = {},
) {
  const collectPlaceholders = rasterFallback !== 'off';
  const started = Date.now();
  if (!selection.length || selection.length > (series ? EXCHANGE_LIMITS.slides : EXCHANGE_LIMITS.documents)) {
    throw new GateError('export.selection');
  }
  if (series && selection.some(frame => frame.getPluginData(TEMPLATE_FRAME) === '1')) {
    throw new GateError('export.series-template');
  }
  const fonts = exportFontChecks(api);
  const hashes = new Map<string, { references: number; path: string; layerName: string; validateOnly?: boolean }>();
  const pendingImageMeta = new WeakMap<Shape, PendingImageMeta>();
  const slotTargets = new WeakMap<Node, SlotTarget>();
  const bindSlotTarget = (node: Node, target: SlotTarget) => {
    if (slotTargets.has(node)) return;
    slotTargets.set(node, target);
    if (node.kind === 'group') {
      for (const child of node.children) bindSlotTarget(child, target);
    }
  };
  const rasterPlaceholders: RasterPlaceholder[] = [];
  const diagnostics: ExportWarning[] = [];
  const blockers: Diagnostic[] = [];
  const fallbackCandidates: RasterFallbackCandidate[] = [];
  let hasHardBlockers = false;
  let omittedBlockers = 0;

  const record = (error: unknown, path: string, layerName?: string, markHard = true) => {
    const diagnostic: Diagnostic = (error && typeof error === 'object' && !(error instanceof Error) && 'code' in error && typeof (error as Diagnostic).code === 'string')
      ? (error as Diagnostic)
      : asDiagnostic(error);
    if (markHard) hasHardBlockers = true;
    if (blockers.length < LIMITS.diagnostics - 1) {
      blockers.push({ ...diagnostic, path: diagnostic.path || path, layerName: diagnostic.layerName ?? layerName });
    } else omittedBlockers++;
  };
  const recordFallbackCandidate = (
    scene: SceneNode,
    path: string,
    localErrors: Diagnostic[],
  ) => {
    const first = localErrors[0];
    const losesTextEditability = containsVisibleText(scene);
    fallbackCandidates.push({
      nodeId: scene.id,
      path: first.path || path,
      layerName: scene.name,
      layerType: scene.type,
      code: first.code,
      ...(first.detail && { detail: first.detail }),
      losesTextEditability,
    });
    for (const err of localErrors) {
      record(err, err.path || path, err.layerName ?? scene.name, false);
    }
  };
  const requireCompatible = () => {
    if (omittedBlockers) blockers.push({ code: 'export.more-errors', path: '', detail: String(omittedBlockers) });
    if (blockers.length) {
      const hard = hasHardBlockers || fallbackCandidates.length === 0 ||
        blockers.some(b => isHardBlockerCode(b.code));
      const token = hard ? undefined : fallbackConsentFingerprint(fallbackCandidates);
      throw new ExportBlocked(blockers, fallbackCandidates, hard, token);
    }
  };
  const attempt = <T>(read: () => T, path: string, layerName: string) => {
    try { return read(); }
    catch (error) {
      if (!(error instanceof GateError) || ['export.node-budget', 'export.asset-budget', 'export.text-size'].includes(error.code)) throw error;
      record(error, path, layerName);
    }
  };
  const makePlaceholderNode = (
    scene: SceneNode, toCanvas: Matrix, at: string, localErrors: Diagnostic[],
    parentList: Node[], slotIndex: number, inheritedOpacity: number,
  ): Node => {
    const first = localErrors[0];
    const losesTextEditability = containsVisibleText(scene);
    const placeholder: Node = {
      id: scene.id, name: packetName(scene.name), kind: 'rect', visible: true, locked: scene.locked,
      opacity: inheritedOpacity, w: Math.max(0.01, scene.width), h: Math.max(0.01, scene.height),
      transform: [[1, 0, 0], [0, 1, 0]],
    };
    rasterPlaceholders.push({
      id: scene.id,
      scene,
      toCanvas,
      path: first.path || at,
      code: first.code,
      detail: first.detail,
      losesTextEditability,
      inheritedOpacity,
      replaceAt(replacement: Node) {
        parentList[slotIndex] = replacement;
      },
    });
    return placeholder;
  };
  const writeRecovery = recoveryWriter();
  let count = 0, textUnits = 0, runs = 0, imageReferences = 0, vectorEdges = 0;

  let documentList: Document[] = selection.flatMap((frame, index) => {
    const path = '/frames/' + index;
    if (frame.type !== 'FRAME') {
      record(new GateError('export.unsupported', path, frame.type), path, frame.name);
      return [];
    }
    const warning = (scene: SceneNode, code: string, at: string, detail?: string) =>
      diagnostics.push({ severity: 'warning', code, path: at, detail, layerName: scene.name });
    const checkContainer = (scene: Container, at: string, root = false) => {
      if (root) checkAppearance(scene, at, record);
      if (root && scene.opacity !== 1) record(new GateError('export.group-opacity', at + '/opacity', String(scene.opacity)), at, scene.name);
      if (scene.layoutMode !== 'NONE') warning(scene, 'export.layout-snapshot', at + '/layoutMode', scene.layoutMode);
      if (scene.type !== 'FRAME') warning(scene, 'export.component-copy', at, scene.type);
      if (scene.clipsContent && ((!root && overflows(scene)) || scene.cornerRadius !== 0))
        warning(scene, 'export.frame-clip-projection', at + '/clipsContent');
    };
    checkContainer(frame, path, true);
    const width = Math.round(frame.width), height = Math.round(frame.height);
    if (!Number.isFinite(frame.width) || !Number.isFinite(frame.height) || width < 1 || height < 1 || width > 5000 || height > 5000) {
      record(new GateError('export.canvas-size', path, frame.width + ' × ' + frame.height), path, frame.name);
      return [];
    }
    if (frame.width !== width || frame.height !== height) warning(frame, 'export.canvas-rounded', path, frame.width + ' × ' + frame.height + ' → ' + width + ' × ' + height);
    if (!frame.clipsContent && overflows(frame)) warning(frame, 'export.canvas-overflow', path + '/clipsContent');
    const toCanvas = inverse(frame.absoluteTransform);

    const registerImageHash = (main: ImagePaint, at: string, layerName: string) => {
      if (!main.imageHash) return reject(at, 'missing image hash');
      const entry = hashes.get(main.imageHash) ?? { references: 0, path: at, layerName, validateOnly: false };
      entry.validateOnly = false;
      entry.references++;
      hashes.set(main.imageHash, entry);
      if (hashes.size > EXCHANGE_LIMITS.assets || ++imageReferences > EXCHANGE_LIMITS.imageReferences) {
        throw new GateError('export.asset-budget', at);
      }
      return main.imageHash;
    };

    const registerValidateOnlyHash = (imageHash: string, at: string, layerName: string) => {
      if (!hashes.has(imageHash)) {
        hashes.set(imageHash, { references: 0, path: at, layerName, validateOnly: true });
        if (hashes.size > EXCHANGE_LIMITS.assets) throw new GateError('export.asset-budget', at);
      }
    };

    const readImage = (main: ImagePaint, at: string, layerName: string, origW: number, origH: number, box?: VectorBox, maskRelTransform?: Matrix): { image: ImageRef; pending?: PendingImageMeta } => {
      if (!main.imageHash || main.scaleMode === 'TILE' || !zeroNoiseFilters(main.filters)) {
        return reject(at, 'image paint parameters');
      }
      const normRot = main.scaleMode === 'CROP' ? 0 : (((main.rotation ?? 0) % 360) + 360) % 360;
      if (normRot !== 0 && normRot !== 90 && normRot !== 180 && normRot !== 270) {
        return reject(at, 'image rotation');
      }
      const hash = registerImageHash(main, at, layerName);
      let rawTransform: Matrix | undefined;
      if (main.scaleMode === 'CROP') {
        if (!main.imageTransform) throw new GateError('export.crop', at, 'missing matrix');
        try { rawTransform = inverse(main.imageTransform); }
        catch { throw new GateError('export.crop', at, 'degenerate matrix'); }
      }
      const needsCropMatrix = main.scaleMode === 'CROP' || normRot !== 0 || Boolean(box) || Boolean(maskRelTransform);
      const image: ImageRef = {
        id: hash,
        mode: needsCropMatrix ? 'CROP' : main.scaleMode,
        ...(rawTransform && { transform: rawTransform }),
        ...((main.opacity ?? 1) !== 1 && { opacity: main.opacity }),
      };
      const pending: PendingImageMeta | undefined = needsCropMatrix ? {
        origW, origH, paintMode: main.scaleMode,
        ...(normRot !== 0 && { paintRotation: normRot }),
        ...(rawTransform && { rawTransform }),
        ...(box && { box }),
        ...(maskRelTransform && { maskRelTransform }),
        scene: frame, toCanvas, path: at,
      } : undefined;
      return { image, pending };
    };

    const buildContainerCorner = (scene: Container, w: number, h: number, at: string) => {
      const radii: [number, number, number, number] = [scene.topLeftRadius, scene.topRightRadius, scene.bottomRightRadius, scene.bottomLeftRadius];
      const allUniform = typeof scene.cornerRadius === 'number';
      if (allUniform) {
        const corner = Math.min(Math.max(0, scene.cornerRadius as number), w / 2, h / 2);
        return { corner, mixedVector: undefined };
      }
      if (radii.every(r => typeof r === 'number' && Number.isFinite(r) && r >= 0)) {
        return { corner: 0, mixedVector: readMixedCornersRect(w, h, radii, scene, at + '/cornerRadius') };
      }
      const numericRadii = radii.filter((r): r is number => typeof r === 'number' && Number.isFinite(r));
      const fallback = numericRadii.length ? Math.min(...numericRadii) : 0;
      return { corner: Math.min(Math.max(0, fallback), w / 2, h / 2), mixedVector: undefined };
    };

    const buildShapeFromPaint = (
      base: Omit<Shape, 'fill' | 'gradient' | 'image'>,
      paint: Paint,
      at: string,
      layerName: string,
      origW: number,
      origH: number,
      box?: VectorBox,
      maskRelTransform?: Matrix,
      ownerScene?: SceneNode,
    ): Shape => {
      let gradient, fill, image: ImageRef | undefined, pending: PendingImageMeta | undefined;
      if (paint.type === 'IMAGE') {
        const res = readImage(paint, at, layerName, origW, origH, box, maskRelTransform);
        image = res.image;
        pending = res.pending;
      } else if (isGradientPaint(paint)) {
        gradient = readGradient(paint, origW, origH, at);
        if (box) gradient = gradientInBox(gradient, origW, origH, box.w, box.h, box.x, box.y, at);
      } else {
        fill = solid(paint, at);
      }
      const out: Shape = { ...base, ...(fill && { fill }), ...(gradient && { gradient }), ...(image && { image }) };
      if (pending) {
        pending.scene = ownerScene ?? frame;
        pendingImageMeta.set(out, pending);
      }
      return out;
    };

    const decorate = (scene: Container, at: string, transform: Shape['transform'], w: number, h: number, root = false, inheritedOpacity = 1) => {
      try {
        const fillList = visiblePaints(scene.fills);
        if (!fillList) return reject(at + '/fills', 'mixed paints');
        const outline = isSimpleSolidStroke(scene, at + '/strokes');
        const effectiveOpacity = root ? 1 : scene.opacity * inheritedOpacity;
        const hasChildren = !root && scene.children.length > 0;
        if (!root && effectiveOpacity < 1 && (fillList.length > 1 || (fillList.length > 0 && (outline || hasChildren)) || (outline && hasChildren))) {
          throw new GateError('export.group-opacity', at + '/opacity', String(scene.opacity));
        }
        const before: Shape[] = [], after: Shape[] = [];
        const base = { kind: 'rect' as const, visible: true, locked: scene.locked, opacity: root ? 1 : effectiveOpacity, w, h, transform };
        const { corner, mixedVector } = buildContainerCorner(scene, w, h, at);
        if ((fillList.length || outline) && (mixedVector || scene.cornerSmoothing)) {
          if (mixedVector && !root) {
            if (scene.cornerSmoothing) warning(scene, 'export.frame-corners', at + '/cornerRadius');
          } else if (typeof scene.cornerRadius === 'symbol' || scene.cornerSmoothing) {
            warning(scene, 'export.frame-corners', at + '/cornerRadius');
          }
        }
        let background: Solid | undefined;
        if (fillList.length === 1) {
          const main = fillList[0];
          if (main.blendMode && main.blendMode !== 'NORMAL') return reject(at + '/fills', 'paint stack or blend');
          if (root && !corner && !mixedVector && main.type === 'SOLID' && scene.visible) {
            background = solid(main, at + '/fills');
          } else {
            const id = scene.id + ':fill', name = packetName(scene.name + ' · фон');
            const shapeBase: Omit<Shape, 'fill' | 'gradient' | 'image'> = mixedVector && !root
              ? { ...base, id, name, kind: 'vector', vector: mixedVector.vector, w: mixedVector.box.w, h: mixedVector.box.h,
                  transform: multiply(transform, [[1, 0, mixedVector.box.x], [0, 1, mixedVector.box.y]]) }
              : { ...base, id, name, corner };
            before.push(buildShapeFromPaint(shapeBase,
              main, at + '/fills', scene.name, w, h, mixedVector && !root ? mixedVector.box : undefined, undefined, scene));
          }
        } else if (fillList.length > 1) {
          if (fillList.some(p => p.blendMode && p.blendMode !== 'NORMAL')) return reject(at + '/fills', 'paint stack or blend');
          fillList.forEach((main, fi) => {
            const id = scene.id + ':fill:' + fi, name = packetName(scene.name + ' · фон ' + (fi + 1));
            const shapeBase: Omit<Shape, 'fill' | 'gradient' | 'image'> = mixedVector && !root
              ? { ...base, id, name, kind: 'vector', vector: mixedVector.vector, w: mixedVector.box.w, h: mixedVector.box.h,
                  transform: multiply(transform, [[1, 0, mixedVector.box.x], [0, 1, mixedVector.box.y]]) }
              : { ...base, id, name, corner };
            before.push(buildShapeFromPaint(shapeBase,
              main, at + '/fills/' + fi, scene.name, w, h, mixedVector && !root ? mixedVector.box : undefined, undefined, scene));
          });
        }
        if (outline) {
          if (typeof scene.strokeWeight !== 'number' || [scene.strokeTopWeight, scene.strokeRightWeight,
            scene.strokeBottomWeight, scene.strokeLeftWeight].some(value => value !== undefined && value !== scene.strokeWeight))
            throw new GateError('export.stroke', at + '/strokes', 'nonuniform width');
          const offset = scene.strokeWeight * (scene.strokeAlign === 'INSIDE' ? .5 : scene.strokeAlign === 'OUTSIDE' ? -.5 : 0);
          const sw = w - 2 * offset, sh = h - 2 * offset;
          if (sw < .01 || sh < .01) throw new GateError('export.stroke', at + '/strokes', 'width exceeds frame');
          const stroke = readStroke(scene, outline, at + '/strokes', true, true);
          const strokeCorner = corner === 0 ? 0 : clampedCorner(corner - offset, sw, sh);
          after.push({ ...base, id: scene.id + ':stroke', name: packetName(scene.name + ' · обводка'), w: sw, h: sh,
            transform: multiply(transform, [[1, 0, offset], [0, 1, offset]]), corner: strokeCorner, stroke });
        }
        return { before, after, background };
      } catch (error) {
        if (error instanceof GateError) error.layerName ??= scene.name;
        throw error;
      }
    };

    const projectRigidTransform = (raw: Matrix, w: number, h: number, at: string): Matrix => {
      const normalized = normalizeRigid(raw, w, h);
      if (!normalized) throw new GateError('export.affine', at + '/transform');
      return normalized;
    };

    const tryNativeMaskPair = (children: readonly SceneNode[], at: string, inheritedOpacity: number): Node | undefined => {
      if (children.length !== 2) return undefined;
      const [maskNode, photoNode] = children;
      if (!maskNode.visible || !photoNode.visible) return undefined;
      if (!('isMask' in maskNode) || !maskNode.isMask) return undefined;
      const maskType = 'maskType' in maskNode ? maskNode.maskType : 'ALPHA';
      if (maskType === 'LUMINANCE') return undefined;
      if (maskType !== 'VECTOR' && !isOpaqueMaskFill(maskNode)) return undefined;
      if (photoNode.type !== 'RECTANGLE' || photoNode.isMask) return undefined;
      if (photoNode.cornerRadius !== 0 || photoNode.cornerSmoothing) return undefined;
      if (hasVisibleStroke(photoNode) || hasVisibleEffects(photoNode) || ('strokes' in maskNode && hasVisibleStroke(maskNode)) || hasVisibleEffects(maskNode)) return undefined;
      if (maskNode.opacity !== 1) return undefined;
      if ('blendMode' in maskNode && maskNode.blendMode !== 'NORMAL' && maskNode.blendMode !== 'PASS_THROUGH') return undefined;
      if ('blendMode' in photoNode && photoNode.blendMode !== 'NORMAL' && photoNode.blendMode !== 'PASS_THROUGH') return undefined;
      if (!['RECTANGLE', 'ELLIPSE', 'VECTOR', 'POLYGON', 'STAR', 'BOOLEAN_OPERATION'].includes(maskNode.type)) return undefined;

      const photoPaints = visiblePaints(photoNode.fills);
      if (!photoPaints || photoPaints.length !== 1 || photoPaints[0].type !== 'IMAGE') return undefined;
      const imgPaint = photoPaints[0];
      if (imgPaint.scaleMode === 'TILE' || !zeroNoiseFilters(imgPaint.filters)) return undefined;

      const maskTransform = normalizeRigid(multiply(toCanvas, maskNode.absoluteTransform), maskNode.width, maskNode.height);
      const photoTransform = normalizeRigid(multiply(toCanvas, photoNode.absoluteTransform), photoNode.width, photoNode.height);
      if (!maskTransform || !photoTransform) return undefined;

      const maskInPhoto = multiply(inverse(photoTransform), maskTransform);
      if (!cornersInsideBox(maskInPhoto, maskNode.width, maskNode.height, photoNode.width, photoNode.height)) return undefined;

      const maskRelTransform = multiply(inverse(maskTransform), photoTransform);
      const common = {
        id: photoNode.id, name: packetName(photoNode.name), locked: photoNode.locked, visible: true,
        opacity: photoNode.opacity * inheritedOpacity,
      };
      let shapeBase: Omit<Shape, 'fill' | 'gradient' | 'image'>;
      let targetBox: VectorBox | undefined;
      try {
        if (maskNode.type === 'ELLIPSE') {
          const arc = maskNode.arcData;
          if (arc.innerRadius || arc.endingAngle - arc.startingAngle < 2 * Math.PI - 1e-5) {
            const vec = readArcEllipse(maskNode, at + '/mask');
            targetBox = vec.box;
            shapeBase = { ...common, kind: 'vector', w: vec.box.w, h: vec.box.h, vector: vec.vector,
              transform: multiply(maskTransform, [[1, 0, vec.box.x], [0, 1, vec.box.y]]) };
          } else if (Math.min(maskNode.width, maskNode.height) < 2) {
            const vec = readTinyEllipse(maskNode.width, maskNode.height, at + '/mask', maskNode.name);
            targetBox = vec.box;
            shapeBase = { ...common, kind: 'vector', w: vec.box.w, h: vec.box.h, vector: vec.vector,
              transform: multiply(maskTransform, [[1, 0, vec.box.x], [0, 1, vec.box.y]]) };
          } else {
            shapeBase = { ...common, kind: 'ellipse', w: maskNode.width, h: maskNode.height, transform: maskTransform };
          }
        } else if (maskNode.type === 'RECTANGLE') {
          if (typeof maskNode.cornerRadius === 'number' && !maskNode.cornerSmoothing) {
            shapeBase = { ...common, kind: 'rect', w: maskNode.width, h: maskNode.height,
              corner: clampedCorner(maskNode.cornerRadius, maskNode.width, maskNode.height), transform: maskTransform };
          } else {
            const radii: [number, number, number, number] = [maskNode.topLeftRadius, maskNode.topRightRadius, maskNode.bottomRightRadius, maskNode.bottomLeftRadius];
            const vec = readMixedCornersRect(maskNode.width, maskNode.height, radii, maskNode, at + '/mask');
            targetBox = vec.box;
            shapeBase = { ...common, kind: 'vector', w: vec.box.w, h: vec.box.h, vector: vec.vector,
              transform: multiply(maskTransform, [[1, 0, vec.box.x], [0, 1, vec.box.y]]) };
          }
        } else if (maskNode.type === 'POLYGON' || maskNode.type === 'STAR') {
          const p = readParametricVector(maskNode, at + '/mask');
          targetBox = { x: p.dx, y: p.dy, w: p.w, h: p.h };
          shapeBase = { ...common, kind: 'vector', w: p.w, h: p.h, vector: p.vector,
            transform: multiply(maskTransform, [[1, 0, p.dx], [0, 1, p.dy]]) };
        } else if (maskNode.type === 'BOOLEAN_OPERATION') {
          const b = readBooleanOperation(maskNode, at + '/mask');
          targetBox = b.box;
          shapeBase = { ...common, kind: 'vector', w: b.box.w, h: b.box.h, vector: b.vector,
            transform: multiply(maskTransform, [[1, 0, b.box.x], [0, 1, b.box.y]]) };
        } else if (maskNode.type === 'VECTOR') {
          const v = readVectorShape(maskNode, true, false, 'NONE', 'MITER', false, at + '/mask');
          if (v.kind !== 'vector') return undefined;
          targetBox = v.box;
          shapeBase = { ...common, kind: 'vector', w: v.box.w, h: v.box.h, vector: v.vector,
            transform: multiply(maskTransform, [[1, 0, v.box.x], [0, 1, v.box.y]]) };
        } else return undefined;
      } catch {
        return undefined;
      }

      const relToMask = targetBox
        ? multiply([[1, 0, -targetBox.x], [0, 1, -targetBox.y]], maskRelTransform)
        : maskRelTransform;
      return buildShapeFromPaint(shapeBase, imgPaint, at + '/image', photoNode.name, photoNode.width, photoNode.height, undefined, relToMask, photoNode);
    };

    const tryNestedClipFramePhoto = (scene: Container, at: string, inheritedOpacity: number): Shape | undefined => {
      if (scene.type !== 'FRAME' || !scene.clipsContent || scene.opacity !== 1) return undefined;
      const fList = visiblePaints(scene.fills);
      if (!fList || fList.length > 0 || hasVisibleStroke(scene) || hasVisibleEffects(scene)) return undefined;
      if (scene.children.length !== 1) return undefined;
      const child = scene.children[0];
      if (!child.visible || child.type !== 'RECTANGLE' || child.isMask) return undefined;
      if (child.cornerRadius !== 0 || child.cornerSmoothing || hasVisibleStroke(child) || hasVisibleEffects(child)) return undefined;
      if ('blendMode' in child && child.blendMode !== 'NORMAL' && child.blendMode !== 'PASS_THROUGH') return undefined;
      const childPaints = visiblePaints(child.fills);
      if (!childPaints || childPaints.length !== 1 || childPaints[0].type !== 'IMAGE') return undefined;
      const imgPaint = childPaints[0];
      if (imgPaint.scaleMode === 'TILE' || !zeroNoiseFilters(imgPaint.filters)) return undefined;

      const frameT = normalizeRigid(multiply(toCanvas, scene.absoluteTransform), scene.width, scene.height);
      const childT = normalizeRigid(multiply(toCanvas, child.absoluteTransform), child.width, child.height);
      if (!frameT || !childT) return undefined;
      const frameInChild = multiply(inverse(childT), frameT);
      if (!cornersInsideBox(frameInChild, scene.width, scene.height, child.width, child.height)) return undefined;

      const rel = multiply(inverse(frameT), childT);
      const common = {
        id: child.id, name: packetName(child.name), locked: child.locked, visible: true,
        opacity: child.opacity * inheritedOpacity,
      };
      const { corner, mixedVector } = buildContainerCorner(scene, scene.width, scene.height, at);
      const shapeBase: Omit<Shape, 'fill' | 'gradient' | 'image'> = mixedVector
        ? { ...common, kind: 'vector', w: mixedVector.box.w, h: mixedVector.box.h, vector: mixedVector.vector,
            transform: multiply(frameT, [[1, 0, mixedVector.box.x], [0, 1, mixedVector.box.y]]) }
        : { ...common, kind: 'rect', w: scene.width, h: scene.height, corner, transform: frameT };
      const relFinal = mixedVector ? multiply([[1, 0, -mixedVector.box.x], [0, 1, -mixedVector.box.y]], rel) : rel;
      return buildShapeFromPaint(shapeBase, imgPaint, at + '/image', child.name, child.width, child.height, undefined, relFinal, child);
    };

    const handleSceneFallback = (
      scene: SceneNode, at: string, inheritedOpacity: number, parentList: Node[], localErrors: Diagnostic[], diagStart: number,
    ) => {
      // Discard warnings from abandoned native attempt
      diagnostics.length = diagStart;
      if (localErrors.some(e => isHardBlockerCode(e.code)) || !canIsolateForRaster(scene, false, localErrors)) {
        for (const err of localErrors) record(err, err.path, err.layerName);
        return;
      }
      const auditIssues = auditSubtreeForIsolation(scene, api, registerValidateOnlyHash, at);
      if (auditIssues.length) {
        for (const err of auditIssues) record(err, err.path, err.layerName, true);
        return;
      }
      if (collectPlaceholders) {
        const idx = parentList.length;
        parentList.push(makePlaceholderNode(scene, toCanvas, at, localErrors, parentList, idx, inheritedOpacity));
      } else {
        recordFallbackCandidate(scene, at, localErrors);
      }
    };

    const visit = (scene: SceneNode, at: string, depth: number, inheritedOpacity: number, parentList: Node[]): void => {
      const localErrors: Diagnostic[] = [];
      const diagStart = diagnostics.length;
      const localRecord: ReportBlocker = (error, errPath, errName) => {
        const d = asDiagnostic(error);
        localErrors.push({ ...d, path: d.path || errPath, layerName: d.layerName ?? errName ?? scene.name });
      };
      const shouldStopForContainerFallback = () =>
        localErrors.length > 0 && canIsolateForRaster(scene, false, localErrors);
      try {
        const result = readLayer(scene, at, depth, inheritedOpacity, localRecord, shouldStopForContainerFallback);
        if (localErrors.length) {
          handleSceneFallback(scene, at, inheritedOpacity, parentList, localErrors, diagStart);
          return;
        }
        if (result) {
          const slotIndex = parentList.length;
          parentList.push(result);
          bindSlotTarget(result, { scene, isRoot: false, toCanvas, path: at, inheritedOpacity, parentList, slotIndex });
        }
      } catch (error) {
        if (!(error instanceof GateError) || ['export.node-budget', 'export.asset-budget', 'export.text-size'].includes(error.code)) {
          throw error;
        }
        localRecord(error, error.path || at, error.layerName ?? scene.name);
        handleSceneFallback(scene, at, inheritedOpacity, parentList, localErrors, diagStart);
      }
    };

    const readLayer = (
      scene: SceneNode,
      at: string,
      depth: number,
      inheritedOpacity: number,
      localRecord: ReportBlocker,
      shouldStopForContainerFallback: () => boolean,
    ): Node => {
      if (++count > LIMITS.nodes || depth > EXCHANGE_LIMITS.groupDepth) throw new GateError('export.node-budget', at);
      checkAppearance(scene, at, localRecord, supportsEffects(scene));
      const common = { id: scene.id, name: packetName(scene.name), locked: scene.locked, visible: scene.visible };

      if (scene.type === 'GROUP') {
        const line = markerHint(scene);
        const shaft = scene.children[0];
        if (line && shaft?.type === 'LINE') {
          const outline = isSimpleSolidStroke(shaft, at + '/stroke');
          const transform = normalizeRigid(multiply(toCanvas, shaft.absoluteTransform), shaft.width, shaft.height);
          if (outline && transform) {
            const item: Shape = {
              ...common, kind: 'line', w: shaft.width, h: 0,
              opacity: scene.opacity * inheritedOpacity * (line.opacity ?? 1), transform,
              markers: line.markers, stroke: { ...readStroke(shaft, outline, at + '/stroke'), opacity: line.strokeOpacity ?? outline.opacity },
            };
            writeRecovery(item, recoverNative(api, scene));
            return item;
          }
        }
        if (!scene.children.length) throw new GateError('export.empty-group', at);

        // Priority 2: 1-to-1 photo mask group (check scene.opacity === 1 BEFORE registering assets)
        if (scene.opacity === 1) {
          const maskPair = tryNativeMaskPair(scene.children, at, inheritedOpacity);
          if (maskPair) return maskPair;
        }

        // Priority 3: dedicated mask group (first visible child is a mask) -> isolate entire group
        const firstVisible = scene.children.find(child => child.visible);
        if (firstVisible && 'isMask' in firstVisible && firstVisible.isMask) {
          localRecord(new GateError('export.mask', at + '/children/0/isMask', 'mask group'), at, scene.name);
          return { ...common, kind: 'group', children: [] };
        }

        let childOpacity = inheritedOpacity;
        if (scene.opacity !== 1) {
          if (areBoundingBoxesDisjoint(scene.children) && scene.children.every(c => !maySplitIntoOverlappingLayers(c))) {
            childOpacity = inheritedOpacity * scene.opacity;
          } else {
            localRecord(new GateError('export.group-opacity', at + '/opacity', String(scene.opacity)), at, scene.name);
          }
        }
        if (shouldStopForContainerFallback()) return { ...common, kind: 'group', children: [] };
        const children: Node[] = [];
        for (let i = 0; i < scene.children.length; i++) {
          visit(scene.children[i], at + '/children/' + i, depth + 1, childOpacity, children);
        }
        return { ...common, kind: 'group', children };
      }

      const clipped = scene.type === 'FRAME' && scene.getPluginData(CLIP_TEXT_BOX) === '1';
      if (isContainer(scene) && !clipped) {
        // Priority 2: nested clipping frame wrapping a single overflowing photo
        const photoClip = tryNestedClipFramePhoto(scene, at, inheritedOpacity);
        if (photoClip) return photoClip;

        // Priority 3: dedicated mask frame (first visible child is a mask) -> isolate entire frame
        const firstVisibleChild = scene.children.find(child => child.visible);
        if (firstVisibleChild && 'isMask' in firstVisibleChild && firstVisibleChild.isMask) {
          localRecord(new GateError('export.mask', at + '/children/0/isMask', 'mask container'), at, scene.name);
          return { ...common, kind: 'group', children: [] };
        }

        checkContainer(scene, at);
        let childOpacity = inheritedOpacity;
        if (scene.opacity !== 1) {
          const fillList = visiblePaints(scene.fills);
          const hasDecor = (fillList?.length ?? 1) > 0 || hasVisibleStroke(scene);
          if (!hasDecor && areBoundingBoxesDisjoint(scene.children) && scene.children.every(c => !maySplitIntoOverlappingLayers(c))) {
            childOpacity = inheritedOpacity * scene.opacity;
          } else {
            localRecord(new GateError('export.group-opacity', at + '/opacity', String(scene.opacity)), at, scene.name);
          }
        }
        if (shouldStopForContainerFallback()) return { ...common, kind: 'group', children: [] };
        const transform = projectRigidTransform(multiply(toCanvas, scene.absoluteTransform), scene.width, scene.height, at);
        const { before, after } = decorate(scene, at, transform, scene.width, scene.height, false, childOpacity);
        const children: Node[] = [...before];
        for (let i = 0; i < scene.children.length; i++) {
          visit(scene.children[i], at + '/children/' + i, depth + 1, childOpacity, children);
        }
        children.push(...after);
        if (!children.length) return { ...common, kind: 'rect', w: scene.width, h: scene.height, transform, opacity: 1 };
        count += before.length + after.length;
        if (count > LIMITS.nodes) throw new GateError('export.node-budget', at);
        return { ...common, kind: 'group', children };
      }

      if (scene.type !== 'TEXT' && scene.type !== 'RECTANGLE' && scene.type !== 'ELLIPSE' &&
          scene.type !== 'VECTOR' && scene.type !== 'LINE' && scene.type !== 'POLYGON' &&
          scene.type !== 'STAR' && scene.type !== 'BOOLEAN_OPERATION' && !clipped) {
        return reject(at, scene.type);
      }
      const transform = projectRigidTransform(multiply(toCanvas, scene.absoluteTransform), scene.width, scene.height, at);
      const leaf = { ...common, w: scene.width, h: scene.height, transform, opacity: scene.opacity * inheritedOpacity };

      if (scene.type === 'TEXT' || clipped) {
        const body = scene.type === 'FRAME' ? clipChild(scene, at) : scene;
        if (body !== scene) checkAppearance(body, at, localRecord);
        const fill = typeof body.fills === 'symbol' ? undefined : onePaint(body.fills, at + '/fill');
        const gradient = isGradientPaint(fill) ? fill : undefined;
        const text = readText(api, body, at, fonts.read, diagnostics, localRecord, gradient);
        const projected = gradient && gradientInBox(readGradient(gradient, body.width, body.height, at + '/gradient'),
          body.width, body.height, leaf.w, leaf.h, 0, 0, at + '/gradient');
        if (clipped) text.clip = true;
        textUnits += text.value.length;
        runs += text.runs.length + (text.paragraphs?.length ?? 0);
        if (textUnits > EXCHANGE_LIMITS.textUnits || runs > EXCHANGE_LIMITS.runs) throw new GateError('export.text-size', at);
        const item = { ...leaf, kind: 'text' as const, text, ...(projected && { gradient: projected }) };
        const { legacyLineHeight, ...recovery } = recoverNative(api, scene);
        if (legacyLineHeight === true) {
          for (const style of [text.base, ...text.runs]) {
            if (typeof style.lineHeight === 'object' && style.lineHeight.unit === 'percent') style.lineHeight = style.lineHeight.value / 100;
          }
        }
        writeRecovery(item, recovery);
        return item;
      }

      if (scene.type === 'FRAME') return reject(at, 'frame without supported text clipping');

      const isMixedVectorFills = scene.type === 'VECTOR' && typeof scene.fills === 'symbol';
      const fillList = scene.type === 'LINE' ? [] : isMixedVectorFills ? [] : visiblePaints(scene.fills);
      if (!fillList) return reject(at + '/fill', 'mixed paints');
      if (fillList.some(p => p.blendMode && p.blendMode !== 'NORMAL')) return reject(at + '/fill', 'paint stack or blend');
      const hasMultiFill = fillList.length > 1;
      const main = fillList.length === 1 ? fillList[0] : undefined;
      const outline = isSimpleSolidStroke(scene, at + '/stroke');
      const hasEff = hasVisibleEffects(scene);

      // Inside / Outside stroke on RECTANGLE / ELLIPSE
      const isOffsetStroke = Boolean(
        outline && (scene.type === 'RECTANGLE' || scene.type === 'ELLIPSE') &&
        (scene.strokeAlign === 'INSIDE' || scene.strokeAlign === 'OUTSIDE'),
      );
      if (isOffsetStroke && outline) {
        if (typeof scene.strokeWeight !== 'number' || hasEff || scene.opacity !== 1 ||
            (fillList.length > 0 && inheritedOpacity !== 1) ||
            (scene.type === 'RECTANGLE' && (typeof scene.cornerRadius !== 'number' || scene.cornerSmoothing)) ||
            (scene.type === 'ELLIPSE' && (scene.arcData.innerRadius || scene.arcData.endingAngle - scene.arcData.startingAngle < 2 * Math.PI - 1e-5))) {
          throw new GateError('export.stroke', at + '/stroke', 'offset stroke requires uniform opaque shape without effects');
        }
        const offset = scene.strokeWeight * (scene.strokeAlign === 'INSIDE' ? .5 : -.5);
        const sw = leaf.w - 2 * offset, sh = leaf.h - 2 * offset;
        if (sw < 0.01 || sh < 0.01) throw new GateError('export.stroke', at + '/stroke', 'width exceeds shape');
        const baseCorner = scene.type === 'RECTANGLE' ? clampedCorner(scene.cornerRadius as number, leaf.w, leaf.h) : undefined;
        const strokeCorner = baseCorner === undefined ? undefined : (baseCorner === 0 ? 0 : clampedCorner(baseCorner - offset, sw, sh));
        const strokeSpec = readStroke(scene, outline, at + '/stroke', true, true);
        let strokeShape: Shape;
        if (scene.type === 'ELLIPSE' && Math.min(sw, sh) < 2) {
          const tiny = readTinyEllipse(sw, sh, at + '/stroke', scene.name);
          strokeShape = {
            ...leaf, id: scene.id + ':stroke', name: packetName(scene.name + ' · обводка'),
            kind: 'vector', opacity: inheritedOpacity, w: tiny.box.w, h: tiny.box.h, vector: tiny.vector,
            transform: multiply(transform, [[1, 0, offset + tiny.box.x], [0, 1, offset + tiny.box.y]]),
            stroke: strokeSpec,
          };
        } else {
          strokeShape = {
            ...leaf, id: scene.id + ':stroke', name: packetName(scene.name + ' · обводка'),
            kind: scene.type === 'ELLIPSE' ? 'ellipse' : 'rect', opacity: inheritedOpacity,
            w: sw, h: sh, transform: multiply(transform, [[1, 0, offset], [0, 1, offset]]),
            ...(strokeCorner !== undefined && { corner: strokeCorner }), stroke: strokeSpec,
          };
        }
        if (!fillList.length) return strokeShape;
        const tinyFill = scene.type === 'ELLIPSE' && Math.min(leaf.w, leaf.h) < 2
          ? readTinyEllipse(leaf.w, leaf.h, at + '/fill', scene.name) : undefined;
        const fillChildren = fillList.map((p, fi) => buildShapeFromPaint(
          tinyFill
            ? { ...leaf, id: fillList.length === 1 ? scene.id + ':fill' : scene.id + ':fill:' + fi,
                name: packetName(scene.name), kind: 'vector', opacity: inheritedOpacity,
                w: tinyFill.box.w, h: tinyFill.box.h, vector: tinyFill.vector,
                transform: multiply(transform, [[1, 0, tinyFill.box.x], [0, 1, tinyFill.box.y]]) }
            : { ...leaf, id: fillList.length === 1 ? scene.id + ':fill' : scene.id + ':fill:' + fi,
                name: packetName(scene.name), kind: scene.type === 'ELLIPSE' ? 'ellipse' : 'rect',
                opacity: inheritedOpacity, ...(baseCorner !== undefined && { corner: baseCorner }) },
          p, at + '/fill', scene.name, leaf.w, leaf.h, tinyFill?.box, undefined, scene,
        ));
        count += fillChildren.length + 1;
        if (count > LIMITS.nodes) throw new GateError('export.node-budget', at);
        return { ...common, kind: 'group', children: [...fillChildren, strokeShape] };
      }

      // Multi-fill NORMAL paint stack on supported opaque shape without effects
      if (hasMultiFill) {
        if (scene.opacity !== 1 || inheritedOpacity !== 1 || hasEff) return reject(at + '/fill', 'paint stack or blend');
        if (scene.type !== 'RECTANGLE' && scene.type !== 'ELLIPSE') {
          return reject(at + '/fill', 'paint stack on complex shape');
        }
        let stackKind: 'rect' | 'ellipse' | 'vector' = scene.type === 'ELLIPSE' ? 'ellipse' : 'rect';
        let stackCorner: number | undefined;
        let stackVec: { vector: NonNullable<Shape['vector']>; box: VectorBox } | undefined;
        if (scene.type === 'RECTANGLE') {
          if (typeof scene.cornerRadius === 'number' && !scene.cornerSmoothing) {
            stackCorner = clampedCorner(scene.cornerRadius, leaf.w, leaf.h);
          } else {
            const radii: [number, number, number, number] = [scene.topLeftRadius, scene.topRightRadius, scene.bottomRightRadius, scene.bottomLeftRadius];
            stackVec = readMixedCornersRect(leaf.w, leaf.h, radii, scene, at + '/corners');
            stackKind = 'vector';
          }
        } else if (scene.type === 'ELLIPSE') {
          const isArc = Boolean(scene.arcData.innerRadius || scene.arcData.endingAngle - scene.arcData.startingAngle < 2 * Math.PI - 1e-5);
          if (isArc) {
            stackVec = readArcEllipse(scene, at + '/arc');
            stackKind = 'vector';
          } else if (Math.min(leaf.w, leaf.h) < 2) {
            stackVec = readTinyEllipse(leaf.w, leaf.h, at + '/ellipse', scene.name);
            stackKind = 'vector';
          }
        }
        const stackBase = (id: string, name: string): Omit<Shape, 'fill' | 'gradient' | 'image'> => stackVec
          ? { ...leaf, id, name, kind: 'vector', opacity: 1, w: stackVec.box.w, h: stackVec.box.h, vector: stackVec.vector,
              transform: multiply(transform, [[1, 0, stackVec.box.x], [0, 1, stackVec.box.y]]) }
          : { ...leaf, id, name, kind: stackKind, opacity: 1, ...(stackCorner !== undefined && { corner: stackCorner }) };
        const stackChildren: Node[] = fillList.map((p, fi) => buildShapeFromPaint(
          stackBase(scene.id + ':fill:' + fi, packetName(scene.name + ' · ' + (fi + 1))),
          p, at + '/fill/' + fi, scene.name, leaf.w, leaf.h, stackVec?.box, undefined, scene,
        ));
        if (outline) {
          const strokeSpec = readStroke(scene, outline, at + '/stroke', false, true);
          stackChildren.push({ ...stackBase(scene.id + ':stroke', packetName(scene.name + ' · обводка')), stroke: strokeSpec });
        }
        count += stackChildren.length;
        if (count > LIMITS.nodes) throw new GateError('export.node-budget', at);
        return { ...common, kind: 'group', children: stackChildren };
      }

      // Shape-specific geometry conversion
      const isClosedShape = scene.type === 'RECTANGLE' || scene.type === 'ELLIPSE' || scene.type === 'POLYGON' ||
        scene.type === 'STAR' || scene.type === 'BOOLEAN_OPERATION' ||
        (scene.type === 'VECTOR' && isClosedVectorNetwork(scene));
      const stroke = outline && readStroke(scene, outline, at + '/stroke', false, isClosedShape);

      let kind: Shape['kind'] = scene.type === 'ELLIPSE' ? 'ellipse' : scene.type === 'LINE' ? 'line' : 'rect';
      let w = leaf.w, h = leaf.h;
      let shapeTransform = transform;
      let vector: Shape['vector'] | undefined;
      let box: VectorBox | undefined;
      let corner: number | undefined;
      let curved: { corner: number; quadraticCorners: [number, number] } | undefined;
      let effectiveMain = main;

      if (scene.type === 'RECTANGLE') {
        if (typeof scene.cornerRadius === 'number' && !scene.cornerSmoothing) {
          corner = clampedCorner(scene.cornerRadius, leaf.w, leaf.h);
        } else {
          const radii: [number, number, number, number] = [scene.topLeftRadius, scene.topRightRadius, scene.bottomRightRadius, scene.bottomLeftRadius];
          const res = readMixedCornersRect(leaf.w, leaf.h, radii, scene, at + '/corners');
          kind = 'vector';
          vector = res.vector;
          box = res.box;
          w = box.w;
          h = box.h;
          shapeTransform = multiply(transform, [[1, 0, box.x], [0, 1, box.y]]);
        }
      } else if (scene.type === 'ELLIPSE') {
        const isArc = Boolean(scene.arcData.innerRadius || scene.arcData.endingAngle - scene.arcData.startingAngle < 2 * Math.PI - 1e-5);
        if (isArc) {
          const res = readArcEllipse(scene, at + '/arc');
          kind = 'vector';
          vector = res.vector;
          box = res.box;
          w = box.w;
          h = box.h;
          shapeTransform = multiply(transform, [[1, 0, box.x], [0, 1, box.y]]);
        } else if (Math.min(leaf.w, leaf.h) < 2) {
          const res = readTinyEllipse(leaf.w, leaf.h, at + '/ellipse', scene.name);
          kind = 'vector';
          vector = res.vector;
          box = res.box;
          w = box.w;
          h = box.h;
        }
      } else if (scene.type === 'BOOLEAN_OPERATION') {
        const res = readBooleanOperation(scene, at + '/vector');
        kind = 'vector';
        vector = res.vector;
        box = res.box;
        w = box.w;
        h = box.h;
        shapeTransform = multiply(transform, [[1, 0, box.x], [0, 1, box.y]]);
      } else if (scene.type === 'POLYGON' || scene.type === 'STAR') {
        const res = readParametricVector(scene, at + '/vector');
        kind = 'vector';
        vector = res.vector;
        box = { x: res.dx, y: res.dy, w: res.w, h: res.h };
        w = res.w;
        h = res.h;
        shapeTransform = multiply(transform, [[1, 0, res.dx], [0, 1, res.dy]]);
      } else if (scene.type === 'VECTOR') {
        if ((vectorEdges += scene.vectorNetwork.segments.length) > VECTOR_LIMITS.totalCommands) {
          throw new GateError('export.vector', at + '/vector', 'document vector budget');
        }
        const canSplit = scene.opacity * inheritedOpacity === 1 && !hasEff;
        if (isMixedVectorFills) {
          const regions = scene.vectorNetwork.regions ?? [];
          const mixedMultiRegionOk = canSplit && !stroke && regions.length > 0 &&
            regions.every(r => Array.isArray(r.fills) && (visiblePaints(r.fills)?.length ?? 0) === 1);
          if (!mixedMultiRegionOk) return reject(at + '/fill', 'mixed paints');
        }
        curved = isMixedVectorFills ? undefined : readQuadraticRectangle(scene, Boolean(main));
        if (!curved) {
          const vRes = readVectorShape(
            scene, isMixedVectorFills || Boolean(main), Boolean(stroke),
            stroke ? (typeof scene.strokeCap === 'symbol' ? 'NONE' : (scene.strokeCap ?? 'NONE')) : 'NONE',
            stroke ? (scene.strokeJoin ?? 'MITER') : 'MITER',
            canSplit, at + '/vector', !hasEff, Boolean(stroke?.dash),
          );
          if (vRes.kind === 'line') {
            kind = 'line';
            w = vRes.w;
            h = 0;
            shapeTransform = multiply(transform, vRes.transform);
            if (vRes.dropFill) effectiveMain = undefined;
          } else if (vRes.kind === 'group') {
            const parts: Node[] = vRes.parts.map((part, pi) => {
              const pTransform = multiply(transform, [[1, 0, part.box.x], [0, 1, part.box.y]]);
              const pBase: Omit<Shape, 'fill' | 'gradient' | 'image'> = {
                ...common, id: scene.id + ':part:' + pi, name: packetName(scene.name + ' · ' + (pi + 1)),
                kind: 'vector', w: part.box.w, h: part.box.h, opacity: 1,
                transform: pTransform, vector: part.vector,
              };
              const pPaint = part.fills ? onePaint(part.fills, at + '/part/' + pi) : (part.hasFill ? main : undefined);
              const outShape = pPaint
                ? buildShapeFromPaint(pBase, pPaint, at + '/part/' + pi, scene.name, leaf.w, leaf.h, part.box, undefined, scene)
                : pBase as Shape;
              if (part.hasStroke && stroke) outShape.stroke = stroke;
              return outShape;
            });
            count += parts.length;
            if (count > LIMITS.nodes) throw new GateError('export.node-budget', at);
            return { ...common, kind: 'group', children: parts };
          } else {
            kind = 'vector';
            vector = vRes.vector;
            box = vRes.box;
            w = box.w;
            h = box.h;
            shapeTransform = multiply(transform, [[1, 0, box.x], [0, 1, box.y]]);
            if (vRes.dropFill) effectiveMain = undefined;
          }
        }
      }

      let image: ImageRef | undefined;
      let pending: PendingImageMeta | undefined;
      let fill, gradient;
      if (effectiveMain?.type === 'IMAGE') {
        const res = readImage(effectiveMain, at + '/image', scene.name, leaf.w, leaf.h, box);
        image = res.image;
        pending = res.pending;
      } else if (isGradientPaint(effectiveMain)) {
        gradient = readGradient(effectiveMain, leaf.w, leaf.h, at + '/gradient');
        if (box) gradient = gradientInBox(gradient, leaf.w, leaf.h, w, h, box.x, box.y, at + '/gradient');
      } else {
        fill = solid(effectiveMain, at + '/fill');
      }
      const shape: Shape = {
        ...leaf, kind, w, h, transform: shapeTransform,
        ...(vector && { vector }),
        ...(corner !== undefined && { corner }),
        ...curved, ...(image && { image }), ...(fill && { fill }), ...(gradient && { gradient }), ...(stroke && { stroke }),
      };
      if (pending) {
        pending.scene = scene;
        pendingImageMeta.set(shape, pending);
      }
      if (supportsEffects(scene) && hasEff) {
        const ancestors = scene.parent?.type === 'GROUP' ? scene.parent.absoluteTransform : frame.absoluteTransform;
        const axesMatch = [frame.absoluteTransform, ancestors].every(matrix =>
          Math.abs(matrix[0][0] - 1) < 1e-5 && Math.abs(matrix[1][1] - 1) < 1e-5 &&
          Math.abs(matrix[0][1]) < 1e-5 && Math.abs(matrix[1][0]) < 1e-5);
        const effects = readEffects(activeEffects(scene.effects), shape, at + '/effects', axesMatch);
        if (effects.length === 1) shape.effect = effects[0];
        else if (effects.length > 1) {
          shape.effects = effects;
          diagnostics.push({ severity: 'warning', code: 'effect.stack-projection', path: at + '/effects', layerName: scene.name });
        }
        for (const effect of effects) {
          if (effect.kind === 'DROP_SHADOW' && (shape.opacity !== 1 || shape.fill?.opacity !== 1 ||
              shape.stroke && shape.stroke.opacity !== 1)) {
            diagnostics.push({ severity: 'warning', code: 'effect.alpha-shadow', path: at + '/effects', layerName: scene.name });
          }
          if (effect.radius > 0) diagnostics.push({ severity: 'warning', code: 'effect.soft-edge', path: at + '/effects', layerName: scene.name });
          if ('spread' in effect && effect.spread)
            diagnostics.push({ severity: 'warning', code: 'effect.spread-edge', path: at + '/effects/spread', layerName: scene.name });
        }
      }
      writeRecovery(shape, recoverNative(api, scene));
      return shape;
    };

    const { before, after, background } = attempt(() => decorate(frame, path, [[1, 0, 0], [0, 1, 0]], width, height, true, 1), path, frame.name)
      ?? { before: [], after: [], background: undefined };
    let nodes: Node[] = [...before];
    for (let bi = 0; bi < nodes.length; bi++) {
      bindSlotTarget(nodes[bi], { scene: frame, isRoot: true, toCanvas, path, inheritedOpacity: 1, parentList: nodes, slotIndex: bi });
    }
    for (let i = 0; i < frame.children.length; i++) {
      visit(frame.children[i], path + '/nodes/' + i, 0, 1, nodes);
    }
    nodes.push(...after);
    for (let ai = nodes.length - after.length; ai < nodes.length; ai++) {
      bindSlotTarget(nodes[ai], { scene: frame, isRoot: true, toCanvas, path, inheritedOpacity: 1, parentList: nodes, slotIndex: ai });
    }
    if (!frame.visible && nodes.length) {
      warning(frame, 'export.canvas-hidden', path + '/visible');
      nodes = [{ id: frame.id + ':hidden', name: packetName(frame.name), kind: 'group', visible: false, locked: frame.locked, children: nodes }];
      count++;
    }
    count += before.length + after.length;
    if (count > LIMITS.nodes) throw new GateError('export.node-budget', path);
    return [{
      id: frame.id, name: packetName(frame.name), kind: frame.getPluginData(TEMPLATE_FRAME) === '1' ? 'template' : 'card',
      slides: [{ id: frame.id, name: packetName(frame.name), width, height, ...(background && { background }), nodes }],
    }];
  });

  if (series && documentList.length) {
    const [first] = documentList;
    const metadata = selection.map(frame => frame.getPluginData(SERIES_FRAME));
    let title = first.name;
    const [hint] = metadata;
    if (hint && hint.length <= 2048 && metadata.every(value => value === hint)) {
      try {
        const { name: savedName } = JSON.parse(hint);
        if (typeof savedName === 'string' && savedName.length <= 200) title = savedName;
      } catch { /* An explicit series remains available with its first frame name. */ }
    }
    documentList = [{ ...first, name: packetName(name?.trim() || title), slides: documentList.flatMap(doc => doc.slides) }];
  }

  diagnostics.push(...await fonts.verify());
  checkpoint(signal);
  const readMs = Date.now() - started;
  const rasterStarted = Date.now();

  // Phase 1: Fetch, inspect, decode, and normalize referenced Figma image hashes
  const fetchedImages = new Map<string, { bytes: Uint8Array; width: number; height: number }>();
  let inputBytes = 0, inputPixels = 0, inputReferenced = 0;
  for (const [hash, { references, path, layerName }] of hashes) {
    await tick();
    checkpoint(signal);
    try {
      const source = api.getImageByHash(hash);
      if (!source) throw new GateError('export.image-missing');
      const size = await source.getSizeAsync();
      checkpoint(signal);
      const imagePixels = size.width * size.height;
      if (!Number.isInteger(size.width) || size.width < 1 || size.width > LIMITS.imageDimension ||
          !Number.isInteger(size.height) || size.height < 1 || size.height > LIMITS.imageDimension ||
          imagePixels > LIMITS.imagePixels) {
        throw new GateError('export.asset-budget');
      }
      inputPixels += imagePixels;
      if (inputPixels > EXCHANGE_LIMITS.totalImagePixels) {
        record(new GateError('export.asset-budget'), path, layerName);
        break;
      }
      let bytes = await source.getBytesAsync();
      checkpoint(signal);
      if (bytes.length > EXCHANGE_LIMITS.assetBytes) throw new GateError('export.asset-budget');
      inputBytes += bytes.length;
      inputReferenced += bytes.length * references;
      if (inputBytes > EXCHANGE_LIMITS.totalAssetBytes || inputReferenced > EXCHANGE_LIMITS.referencedAssetBytes) {
        record(new GateError('export.asset-budget'), path, layerName);
        break;
      }
      const webp = bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70;
      const gif = bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70;
      const info = webp ? { ...inspectWebP(bytes, rasterLimits, path), mime: 'image/webp' }
        : gif ? { ...inspectStaticGif(bytes, rasterLimits, path), mime: 'image/gif', orientation: undefined }
          : inspectImage(bytes, rasterLimits, path);
      if (!info || (info.mime !== 'image/png' && info.mime !== 'image/jpeg' && info.mime !== 'image/webp' && info.mime !== 'image/gif')) {
        throw new GateError('image.codec-unsupported');
      }
      const { mime } = info;
      const swap = (info.orientation ?? 1) >= 5;
      if ((swap ? info.height : info.width) !== size.width || (swap ? info.width : info.height) !== size.height) {
        throw new GateError('export.image-dimensions');
      }
      if (mime === 'image/png' || mime === 'image/jpeg') decodeRaster({ width: info.width, height: info.height, mime, id: hash, bytes }, true);
      if (webp || gif || info.orientation) {
        if (!normalizeRaster) throw new GateError('image.decoder');
        const maximum = Math.min(EXCHANGE_LIMITS.assetBytes, EXCHANGE_LIMITS.totalAssetBytes);
        if (maximum < 1) throw new GateError('export.asset-budget');
        bytes = await normalizeRaster({ ...size, mime, bytes }, maximum);
        checkpoint(signal);
        if (bytes.length > maximum) throw new GateError('export.asset-budget');
        const normalized = inspectImage(bytes, rasterLimits, path);
        if (!normalized || normalized.codec !== 'png' || normalized.width !== size.width || normalized.height !== size.height || normalized.orientation) {
          throw new GateError('image.transcode-result');
        }
        decodeRaster({ ...size, mime: 'image/png', id: hash, bytes });
        diagnostics.push({ severity: 'warning', code: 'export.image-normalized', path, layerName, detail: info.mime + ' → PNG' });
      }
      fetchedImages.set(hash, { bytes, width: size.width, height: size.height });
    } catch (error) {
      checkpoint(signal);
      record(error, path, layerName);
    }
  }

  // Phase 2: Resolve pending image transforms (CROP, rotated FILL/FIT, mask, inset vector box)
  const resolveImageTransforms = (list: Node[], parentAt: string) => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      const at = parentAt + '/' + i;
      if (node.kind === 'group') {
        resolveImageTransforms(node.children, at + '/children');
        continue;
      }
      if (node.kind === 'text' || !node.image) continue;
      const pending = pendingImageMeta.get(node);
      if (!pending) continue;
      const slot = slotTargets.get(node);
      if (slot?.failed) continue;
      const asset = fetchedImages.get(node.image.id);
      if (!asset) continue;
      const mat = reprojectImageMatrix(pending, asset, node.w, node.h);
      if (mat) {
        node.image = { ...node.image, mode: 'CROP', transform: mat };
      } else {
        const err: Diagnostic = { code: 'export.crop', path: at + '/image/transform', detail: 'skew, aspect ratio or zoom', layerName: node.name };
        const owner = slot && !slot.isRoot ? slot : undefined;
        const canIsolate = owner && canIsolateForRaster(owner.scene, false, [err]);
        if (collectPlaceholders && owner && canIsolate) {
          owner.failed = true;
          owner.parentList[owner.slotIndex] = makePlaceholderNode(owner.scene, owner.toCanvas, owner.path, [err], owner.parentList, owner.slotIndex, owner.inheritedOpacity);
        } else if (owner && canIsolate) {
          owner.failed = true;
          recordFallbackCandidate(owner.scene, err.path, [err]);
        } else {
          record(err, err.path, node.name);
        }
      }
    }
  };
  documentList.forEach((doc, d) => doc.slides.forEach((slide, s) =>
    resolveImageTransforms(slide.nodes, '/documents/' + d + '/slides/' + s + '/nodes')));

  // Phase 2.5: Enforce fallback candidate budget & exact consent fingerprint BEFORE any exportAsync
  const activeCount = collectPlaceholders ? rasterPlaceholders.length : fallbackCandidates.length;
  if (activeCount > EXCHANGE_LIMITS.assets) {
    hasHardBlockers = true;
    blockers.unshift({ code: 'export.fallback-budget', path: '/frames', detail: `${activeCount} > ${EXCHANGE_LIMITS.assets}` });
    if (blockers.length >= LIMITS.diagnostics) {
      omittedBlockers += blockers.length - (LIMITS.diagnostics - 1);
      blockers.length = LIMITS.diagnostics - 1;
    }
  }
  if (typeof rasterFallback === 'object' && !hasHardBlockers && !blockers.length && rasterPlaceholders.length) {
    const currentCandidates: RasterFallbackCandidate[] = rasterPlaceholders.map(ph => ({
      nodeId: ph.scene.id,
      path: ph.path,
      layerName: ph.scene.name,
      layerType: ph.scene.type,
      code: ph.code,
      ...(ph.detail && { detail: ph.detail }),
      losesTextEditability: ph.losesTextEditability,
    }));
    const currentToken = fallbackConsentFingerprint(currentCandidates);
    if (currentToken !== rasterFallback.approvedFingerprint) {
      const staleDiagnostics: Diagnostic[] = currentCandidates.map(c => ({
        code: c.code, path: c.path, detail: c.detail, layerName: c.layerName,
      }));
      throw new ExportBlocked(staleDiagnostics, currentCandidates, false, currentToken);
    }
  }

  // Phase 3: If consent verified (or internal 'apply') and no hard blockers, rasterize isolated placeholders
  const rasterAssets = new Map<string, { bytes: Uint8Array; width: number; height: number }>();
  if (collectPlaceholders && !hasHardBlockers && !blockers.length && rasterPlaceholders.length) {
    for (let pi = 0; pi < rasterPlaceholders.length; pi++) {
      const ph = rasterPlaceholders[pi];
      await tick();
      checkpoint(signal);
      try {
        if (ph.scene.removed || !ph.scene.visible || containsVisibleText(ph.scene) !== ph.losesTextEditability) {
          throw new GateError('export.stale-state', ph.path, 'layer changed during export');
        }
        const bounds = validRenderBounds(ph.scene);
        if (!bounds) throw new GateError('export.asset-budget', ph.path, 'invalid render bounds');
        const bytes = await ph.scene.exportAsync({ format: 'PNG', contentsOnly: true, constraint: { type: 'SCALE', value: 1 } });
        checkpoint(signal);
        if (bytes.length > EXCHANGE_LIMITS.assetBytes) throw new GateError('export.asset-budget', ph.path);
        const info = inspectImage(bytes, rasterLimits, ph.path);
        if (!info || info.codec !== 'png' || info.orientation) throw new GateError('image.transcode-result', ph.path);
        decodeRaster({ width: info.width, height: info.height, mime: 'image/png', id: ph.id, bytes }, true);
        const rKey = 'fallback:' + pi + ':' + ph.id;
        rasterAssets.set(rKey, { bytes, width: info.width, height: info.height });
        const transform = normalizeRigid(multiply(ph.toCanvas, [[1, 0, bounds.x], [0, 1, bounds.y]]), bounds.width, bounds.height);
        if (!transform) throw new GateError('export.affine', ph.path);
        const replacement: Shape = {
          id: ph.id,
          name: packetName(ph.scene.name),
          kind: 'rect',
          visible: true,
          locked: ph.scene.locked,
          opacity: ph.inheritedOpacity,
          w: bounds.width,
          h: bounds.height,
          transform,
          image: { id: rKey, mode: 'FILL' },
        };
        ph.replaceAt(replacement);
        diagnostics.push({
          severity: 'warning',
          code: 'export.raster-fallback',
          path: ph.path,
          layerName: ph.scene.name,
          detail: [ph.code, ph.detail, ph.losesTextEditability ? 'text-rasterized' : undefined].filter(Boolean).join(' · '),
        });
      } catch (error) {
        checkpoint(signal);
        record(error, ph.path, ph.scene.name);
      }
    }
  }

  requireCompatible();

  // Phase 4: Add ONLY actually referenced assets into encoder & rekey IDs
  const encoder = createExchangeEncoder({ limits: LIMITS, hashStats });
  const capabilities = new Set<string>();
  const addedAssets = new Map<string, { id: string; width: number; height: number }>();
  let pixels = 0, outputBytes = 0, outputReferenced = 0, referencedPixels = 0;

  const finalizeNodeAssets = (node: Node, at: string): Node => {
    if (node.kind === 'group') {
      return { ...node, children: node.children.map((child, index) => finalizeNodeAssets(child, at + '/children/' + index)) };
    }
    if (node.kind === 'text' || !node.image) return node;
    const key = node.image.id;
    let info = addedAssets.get(key);
    const source = rasterAssets.get(key) ?? fetchedImages.get(key);
    if (!source) return node;
    const imagePixels = source.width * source.height;
    referencedPixels += imagePixels;
    outputReferenced += source.bytes.length;
    if (referencedPixels > EXCHANGE_LIMITS.referencedImagePixels || outputReferenced > EXCHANGE_LIMITS.referencedAssetBytes) {
      record(new GateError('export.asset-budget'), at, node.name);
      return node;
    }
    if (!info) {
      const { id, codec, width, height, added } = encoder.addAsset(source.bytes, at);
      if (added) {
        outputBytes += source.bytes.length;
        pixels += imagePixels;
      }
      if (outputBytes > EXCHANGE_LIMITS.totalAssetBytes || pixels > EXCHANGE_LIMITS.totalImagePixels) {
        record(new GateError('export.asset-budget'), at, node.name);
        return node;
      }
      capabilities.add('raster.' + codec);
      info = { id, width, height };
      addedAssets.set(key, info);
    }
    return { ...node, image: { ...node.image, id: info.id } };
  };
  documentList = documentList.map((doc, d) => ({
    ...doc,
    slides: doc.slides.map((slide, s) => ({
      ...slide,
      nodes: slide.nodes.map((node, n) => finalizeNodeAssets(node, '/documents/' + d + '/slides/' + s + '/nodes/' + n)),
    })),
  }));
  requireCompatible();

  const time = Date.now();
  if (diagnostics.length > LIMITS.diagnostics) {
    const important = new Set([
      'export.raster-fallback', 'export.frame-clip-projection', 'export.frame-corners',
      'export.component-copy', 'export.font-axes',
    ]);
    const first = new Set<string>();
    const representatives = diagnostics.filter(entry => {
      if (!important.has(entry.code) || first.has(entry.code)) return false;
      first.add(entry.code);
      return true;
    });
    const tail = diagnostics.filter(entry => !representatives.includes(entry));
    diagnostics.splice(0, diagnostics.length, ...representatives, ...tail);
    const omitted = diagnostics.length - LIMITS.diagnostics + 1;
    diagnostics.length = LIMITS.diagnostics - 1;
    diagnostics.push({ severity: 'warning', code: 'import.more-warnings', path: '', detail: String(omitted) });
  }
  const encoded = encoder.encode({
    format: EXCHANGE_FORMAT, ...typographyEnvelope(documentList, [...capabilities]), createdAt: new Date().toISOString(),
    producer: { id: 'figma', version: 'f2.1' },
    diagnostics: diagnostics.map(({ severity, code, path, detail }) => ({ severity, code, path, ...(detail && { detail }) })),
    documents: documentList,
  });
  const readbackStarted = Date.now();
  const readback = decodeExchange(encoded.bytes, { limits: LIMITS, hashStats });
  projectKartochnayaImport(readback, encoded.bytes.length, (error: unknown) => record(error, ''));
  requireCompatible();
  return {
    bytes: encoded.bytes,
    fileName: exchangeDownloadName(documentList[0].name, 'kartofx', documentList.length - 1),
    count: documentList.length,
    diagnostics,
    readMs,
    rasterMs: time - rasterStarted,
    encodeMs: readbackStarted - time,
    readbackMs: Date.now() - readbackStarted,
  };
}

export async function exportPng(selection: readonly SceneNode[], signal: AbortSignal) {
  const [frame] = selection;
  if (selection.length !== 1 || frame.type !== 'FRAME') throw new GateError('export.png-selection');
  const bounds = frame.absoluteRenderBounds;
  if (!bounds || Math.ceil(bounds.width) > 4096 || Math.ceil(bounds.height) > 4096 ||
      Math.ceil(bounds.width) * Math.ceil(bounds.height) > LIMITS.imagePixels) throw new GateError('export.png-budget');
  const bytes = await frame.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 } });
  checkpoint(signal);
  if (bytes.length > PNG_BYTES) throw new GateError('export.png-budget');
  const info = inspectImage(bytes, { ...EXCHANGE_LIMITS, ...LIMITS }, '/png');
  if (info?.codec !== 'png') throw new GateError('export.png-format');
  return bytes;
}
