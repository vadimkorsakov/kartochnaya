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
  hasFillableVectorGeometry, readArcEllipse, readBooleanOperation, readFillGeometryPaths, readMixedCornersRect,
  readParametricVector, readTinyEllipse, readVectorShape, samePaints, type VectorBox,
} from './vector.ts';
import { EXCHANGE_FORMAT, EXCHANGE_LIMITS, createExchangeEncoder, decodeExchange, typographyEnvelope } from '../../../src/exchange/index.mjs';
import { ExchangeError } from '../../../src/exchange/data.mjs';
import { parseVectorPath, VECTOR_LIMITS } from '../../../src/exchange/vector-path.mjs';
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
import { textParagraphs } from '../../../src/model/text-paragraphs.mjs';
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
  subtreeDigest?: string;
};

export function fallbackConsentFingerprint(
  candidates: readonly RasterFallbackCandidate[],
  documentDigest = '',
): string {
  const canonical = [
    documentDigest,
    candidates.map(c => [
      c.nodeId, c.path, c.layerName, c.layerType, c.code, c.detail ?? '', c.losesTextEditability, c.subtreeDigest ?? '',
    ]),
  ];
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
  'export.fallback-budget', 'export.hidden-layer', 'export.stale-state', 'export.internal-placeholder',
]);

const DEFAULT_OT_FEATURES = new Set(['KERN', 'LIGA', 'CLIG', 'CALT']);
const rasterLimits = { ...EXCHANGE_LIMITS, ...LIMITS };

type IndexedPaint = { paint: Paint; rawIndex: number };

function indexedVisiblePaints(paints: readonly Paint[] | PluginAPI['mixed']): IndexedPaint[] | undefined {
  if (typeof paints === 'symbol') return undefined;
  const visible: IndexedPaint[] = [];
  for (let i = 0; i < paints.length; i++) {
    const paint = paints[i];
    if (paint.visible !== false) visible.push({ paint, rawIndex: i });
  }
  if (visible.length > 1) return visible.filter(item => (item.paint.opacity ?? 1) !== 0);
  return visible;
}

function visiblePaints(paints: readonly Paint[] | PluginAPI['mixed']): Paint[] | undefined {
  return indexedVisiblePaints(paints)?.map(item => item.paint);
}

function oneIndexedPaint(paints: readonly Paint[] | PluginAPI['mixed'], path: string): IndexedPaint | undefined {
  const visible = indexedVisiblePaints(paints);
  if (!visible) return reject(path, 'mixed paints');
  if (visible.length > 1 || visible.some(({ paint }) => paint.blendMode && paint.blendMode !== 'NORMAL')) {
    return reject(path, 'paint stack or blend');
  }
  return visible[0];
}

function onePaint(paints: readonly Paint[] | PluginAPI['mixed'], path: string): Paint | undefined {
  return oneIndexedPaint(paints, path)?.paint;
}

function imagePaintRawIndices(paints: readonly Paint[] | PluginAPI['mixed'] | undefined): number[] {
  if (!paints || typeof paints === 'symbol') return [];
  return (indexedVisiblePaints(paints) ?? [])
    .filter(entry => entry.paint.type === 'IMAGE')
    .map(entry => entry.rawIndex);
}

function imagePaintRawIndex(paints: readonly Paint[] | PluginAPI['mixed'] | undefined): number | undefined {
  return imagePaintRawIndices(paints)[0];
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

function clippedUnboundedBox(
  scene: SceneNode,
  bounds: { x: number; y: number; width: number; height: number },
): { x: number; y: number; width: number; height: number } | undefined {
  let hasClipAncestor = false;
  let anc: BaseNode | null = scene.parent;
  for (let steps = 0; anc && steps < 1024; steps++) {
    if (anc.type === 'PAGE' || anc.type === 'DOCUMENT') break;
    if ('type' in anc && isContainer(anc as SceneNode) && (anc as Container).clipsContent) {
      hasClipAncestor = true;
      break;
    }
    anc = anc.parent;
  }
  if (!hasClipAncestor) return undefined;
  const bbox = 'absoluteBoundingBox' in scene ? scene.absoluteBoundingBox : null;
  if (!bbox || ![bbox.x, bbox.y, bbox.width, bbox.height].every(Number.isFinite)) return undefined;
  if (bbox.width <= bounds.width + 1 && bbox.height <= bounds.height + 1) return undefined;
  return { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height };
}

function isHardBlockerCode(code: string): boolean {
  return HARD_BLOCKER_CODES.has(code) || code.startsWith('image.');
}

function canIsolateForRaster(scene: SceneNode, isRoot: boolean, errors: Diagnostic[]): boolean {
  if (isRoot || !scene.visible || typeof scene.exportAsync !== 'function') return false;
  if ('isMask' in scene && scene.isMask) return false;
  if ('blendMode' in scene && scene.blendMode !== 'NORMAL' && scene.blendMode !== 'PASS_THROUGH') return false;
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

function clampMixedRadii(w: number, h: number, radii: [number, number, number, number]): [number, number, number, number] {
  const [tl, tr, br, bl] = radii;
  const f = Math.min(
    1,
    tl + tr > 0 ? w / (tl + tr) : 1,
    bl + br > 0 ? w / (bl + br) : 1,
    tl + bl > 0 ? h / (tl + bl) : 1,
    tr + br > 0 ? h / (tr + br) : 1,
  );
  return [tl * f, tr * f, br * f, bl * f];
}

function buildMixedOffsetStrokeVector(
  w: number,
  h: number,
  sw: number,
  sh: number,
  offset: number,
  align: 'INSIDE' | 'OUTSIDE',
  strokeJoin: StrokeJoin | PluginAPI['mixed'] | undefined,
  radii: [number, number, number, number],
  hasCornerSmoothing: boolean,
  at: string,
): { vector: NonNullable<Shape['vector']>; box: VectorBox } {
  if (hasCornerSmoothing) {
    throw new GateError('export.stroke', at + '/strokes', 'offset stroke with corner smoothing');
  }
  if (sw < 0.01 || sh < 0.01) {
    throw new GateError('export.stroke', at + '/strokes', 'width exceeds shape');
  }
  const baseRadii = clampMixedRadii(w, h, radii);
  if (align === 'INSIDE') {
    if (baseRadii.some(r => r > 0 && r < offset - 1e-4)) {
      throw new GateError('export.stroke', at + '/strokes', 'mixed corner inside stroke exceeds radius');
    }
    if (baseRadii.some(r => r === 0) && strokeJoin !== 'MITER') {
      throw new GateError('export.stroke', at + '/strokes', 'mixed corner inside stroke join');
    }
    if (baseRadii.some(r => r > 0 && Math.abs(r - offset) <= 1e-4) && strokeJoin !== 'ROUND') {
      throw new GateError('export.stroke', at + '/strokes', 'mixed corner inside stroke tangent join');
    }
  }
  if (align === 'OUTSIDE' && baseRadii.some(r => r === 0) && strokeJoin !== 'MITER') {
    throw new GateError('export.stroke', at + '/strokes', 'mixed corner outside stroke join');
  }
  const [otl, otr, obr, obl] = baseRadii.map(r => (r === 0 ? 0 : Math.max(0, r - offset))) as [number, number, number, number];
  if (otl + otr > sw + 1e-4 || obl + obr > sw + 1e-4 || otl + obl > sh + 1e-4 || otr + obr > sh + 1e-4) {
    throw new GateError('export.stroke', at + '/strokes', 'mixed corner offset stroke collision');
  }
  return readMixedCornersRect(sw, sh, [otl, otr, obr, obl], undefined, at + '/strokes');
}

function hashTextUtf16(value: string): string {
  const bytes = new Uint8Array(value.length * 2);
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = code >>> 8;
  }
  return sha256Hex(bytes);
}

function canonicalValue(value: unknown, depth = 0): unknown {
  if (depth > 48) return { $depthExceeded: true };
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'symbol') return { $mixed: true };
  if (typeof value === 'number') return Object.is(value, -0) ? 0 : Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(item => canonicalValue(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const next = canonicalValue((value as Record<string, unknown>)[key], depth + 1);
      if (next !== undefined) out[key] = next;
    }
    return out;
  }
  return String(value);
}

function safeRead<T>(fn: () => T, fallback: T): T {
  try { return fn(); }
  catch { return fallback; }
}

let snapshotTruncSeq = 0;

function snapshotNode(node: SceneNode, budget: { remaining: number; truncated: boolean }, memo: WeakSet<SceneNode>): unknown {
  if (memo.has(node)) return { $ref: node.id };
  if (--budget.remaining < 0) {
    budget.truncated = true;
    return { $truncated: true };
  }
  memo.add(node);
  const base: Record<string, unknown> = {
    id: node.id,
    parentId: node.parent?.id ?? null,
    type: node.type,
    name: node.name,
    visible: node.visible,
    locked: node.locked,
    removed: Boolean(node.removed),
    width: canonicalValue(node.width),
    height: canonicalValue(node.height),
    relativeTransform: canonicalValue(node.relativeTransform),
    absoluteTransform: safeRead(() => canonicalValue(node.absoluteTransform), null),
    absoluteRenderBounds: safeRead(() => canonicalValue('absoluteRenderBounds' in node ? node.absoluteRenderBounds : null), null),
    absoluteBoundingBox: safeRead(() => canonicalValue('absoluteBoundingBox' in node ? node.absoluteBoundingBox : null), null),
  };
  if ('opacity' in node) base.opacity = canonicalValue(node.opacity);
  if ('blendMode' in node) base.blendMode = canonicalValue(node.blendMode);
  if ('isMask' in node) base.isMask = canonicalValue(node.isMask);
  if ('maskType' in node) base.maskType = canonicalValue(node.maskType);
  if ('clipsContent' in node) base.clipsContent = canonicalValue(node.clipsContent);
  if ('layoutMode' in node) base.layoutMode = canonicalValue(node.layoutMode);
  if ('cornerRadius' in node) base.cornerRadius = canonicalValue(node.cornerRadius);
  if ('topLeftRadius' in node) base.topLeftRadius = canonicalValue(node.topLeftRadius);
  if ('topRightRadius' in node) base.topRightRadius = canonicalValue(node.topRightRadius);
  if ('bottomRightRadius' in node) base.bottomRightRadius = canonicalValue(node.bottomRightRadius);
  if ('bottomLeftRadius' in node) base.bottomLeftRadius = canonicalValue(node.bottomLeftRadius);
  if ('cornerSmoothing' in node) base.cornerSmoothing = canonicalValue(node.cornerSmoothing);
  if ('fills' in node) base.fills = canonicalValue(node.fills);
  if ('strokes' in node) base.strokes = canonicalValue(node.strokes);
  if ('strokeWeight' in node) base.strokeWeight = canonicalValue(node.strokeWeight);
  if ('strokeTopWeight' in node) base.strokeTopWeight = canonicalValue(node.strokeTopWeight);
  if ('strokeRightWeight' in node) base.strokeRightWeight = canonicalValue(node.strokeRightWeight);
  if ('strokeBottomWeight' in node) base.strokeBottomWeight = canonicalValue(node.strokeBottomWeight);
  if ('strokeLeftWeight' in node) base.strokeLeftWeight = canonicalValue(node.strokeLeftWeight);
  if ('strokeAlign' in node) base.strokeAlign = canonicalValue(node.strokeAlign);
  if ('strokeJoin' in node) base.strokeJoin = canonicalValue(node.strokeJoin);
  if ('strokeCap' in node) base.strokeCap = canonicalValue(node.strokeCap);
  if ('strokeMiterLimit' in node) base.strokeMiterLimit = canonicalValue(node.strokeMiterLimit);
  if ('dashPattern' in node) base.dashPattern = canonicalValue(node.dashPattern);
  if ('fillStyleId' in node) base.fillStyleId = canonicalValue(node.fillStyleId);
  if ('strokeStyleId' in node) base.strokeStyleId = canonicalValue(node.strokeStyleId);
  if ('effectStyleId' in node) base.effectStyleId = canonicalValue(node.effectStyleId);
  if ('effects' in node) base.effects = canonicalValue(node.effects);
  if ('fillGeometry' in node) base.fillGeometry = safeRead(() => canonicalValue((node as { fillGeometry?: unknown }).fillGeometry), null);
  if ('overrides' in node) base.overrides = safeRead(() => canonicalValue((node as { overrides?: unknown }).overrides), null);
  if ('componentProperties' in node) base.componentProperties = safeRead(() => canonicalValue((node as { componentProperties?: unknown }).componentProperties), null);
  if (typeof node.getPluginData === 'function') {
    base.pluginData = [
      node.getPluginData(CLIP_TEXT_BOX),
      node.getPluginData(TEMPLATE_FRAME),
      node.getPluginData(SERIES_FRAME),
    ];
  }
  if (node.type === 'TEXT') {
    base.charactersLength = node.characters.length;
    base.charactersHash = hashTextUtf16(node.characters);
    base.fontName = canonicalValue(node.fontName);
    base.fontSize = canonicalValue(node.fontSize);
    base.lineHeight = canonicalValue(node.lineHeight);
    base.letterSpacing = canonicalValue(node.letterSpacing);
    base.textDecoration = canonicalValue(node.textDecoration);
    base.textDecorationStyle = canonicalValue(node.textDecorationStyle);
    base.textDecorationColor = canonicalValue(node.textDecorationColor);
    base.textDecorationThickness = canonicalValue(node.textDecorationThickness);
    base.textDecorationOffset = canonicalValue(node.textDecorationOffset);
    base.textDecorationSkipInk = canonicalValue(node.textDecorationSkipInk);
    base.textCase = canonicalValue(node.textCase);
    base.textAutoResize = canonicalValue(node.textAutoResize);
    base.textAlignHorizontal = canonicalValue(node.textAlignHorizontal);
    base.textAlignVertical = canonicalValue(node.textAlignVertical);
    base.textTruncation = canonicalValue(node.textTruncation);
    if ('maxLines' in node) base.maxLines = canonicalValue(node.maxLines);
    if ('textStyleId' in node) base.textStyleId = canonicalValue(node.textStyleId);
    base.paragraphSpacing = canonicalValue(node.paragraphSpacing);
    base.paragraphIndent = canonicalValue(node.paragraphIndent);
    base.hangingPunctuation = canonicalValue(node.hangingPunctuation);
    base.hangingList = canonicalValue(node.hangingList);
    base.leadingTrim = canonicalValue(node.leadingTrim);
    if (node.characters.length <= EXCHANGE_LIMITS.textUnitsPerLayer && typeof node.getStyledTextSegments === 'function') {
      const fullSegs = safeRead(
        () => canonicalValue(node.getStyledTextSegments([...TEXT_FIELDS, 'listOptions', 'listSpacing', 'indentation'])),
        undefined,
      );
      if (fullSegs !== undefined) {
        base.segments = fullSegs;
      } else {
        base.segments = safeRead(() => canonicalValue(node.getStyledTextSegments([...TEXT_FIELDS])), { $segmentsError: true });
        if (node.characters.length > 0) {
          base.paragraphLists = safeRead(
            () => textParagraphs(node.characters).filter(p => p.start !== p.nextStart).map(p => {
              const pEnd = p.start === p.end ? p.nextStart : p.end;
              return [
                canonicalValue(safeRead(() => node.getRangeListOptions(p.start, pEnd), null)),
                canonicalValue(safeRead(() => node.getRangeListSpacing(p.start, pEnd), null)),
                canonicalValue(safeRead(() => node.getRangeIndentation(p.start, pEnd), null)),
              ];
            }),
            null,
          );
        }
      }
    }
  } else if (node.type === 'VECTOR') {
    base.vectorNetwork = canonicalValue(node.vectorNetwork);
    if ('vectorPaths' in node) base.vectorPaths = safeRead(() => canonicalValue(node.vectorPaths), null);
  } else if (node.type === 'ELLIPSE') {
    base.arcData = canonicalValue(node.arcData);
  } else if (node.type === 'POLYGON' || node.type === 'STAR') {
    base.pointCount = canonicalValue(node.pointCount);
    if ('innerRadius' in node) base.innerRadius = canonicalValue(node.innerRadius);
  } else if (node.type === 'BOOLEAN_OPERATION') {
    base.booleanOperation = canonicalValue(node.booleanOperation);
  }
  if ('children' in node) {
    base.children = node.children.map(child => snapshotNode(child, budget, memo));
  }
  return base;
}

function snapshotSceneSubtree(scene: SceneNode, inheritedOpacity: number, toCanvas: Matrix): string {
  const budget = { remaining: Math.max(LIMITS.nodes * 8, 16_384), truncated: false };
  const memo = new WeakSet<SceneNode>();
  const snap = snapshotNode(scene, budget, memo);
  if (budget.truncated) return 'truncated:' + (++snapshotTruncSeq);
  const payload = JSON.stringify([canonicalValue(inheritedOpacity), canonicalValue(toCanvas), snap]);
  return sha256Hex(utf8Encode(payload));
}

function snapshotSelectionState(selection: readonly SceneNode[], series: boolean, name?: string): string {
  const budget = { remaining: Math.max(LIMITS.nodes * 8, 16_384), truncated: false };
  const memo = new WeakSet<SceneNode>();
  const snaps = selection.map(scene => snapshotNode(scene, budget, memo));
  if (budget.truncated) return 'truncated:' + (++snapshotTruncSeq);
  const payload = JSON.stringify([series, name ?? '', snaps]);
  return sha256Hex(utf8Encode(payload));
}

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
  if ('effects' in node && activeEffects(node.effects).some(e => e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW')) {
    return true;
  }
  if (node.type === 'GROUP' || isContainer(node)) {
    if (node.children.length > 0) return true;
    if ('fills' in node) {
      const f = visiblePaints(node.fills);
      if (!f || f.length > 1) return true;
      if (f.length === 1 && 'strokes' in node && hasVisibleStroke(node)) return true;
    }
    return false;
  }
  if (node.type === 'VECTOR') {
    const regions = node.vectorNetwork.regions ?? [];
    if (regions.length > 1) return true;
    const f = visiblePaints(node.fills);
    const hasFills = !f || f.length > 0;
    const fillable = hasFills && hasFillableVectorGeometry(node);
    if (fillable && hasVisibleStroke(node)) return true;
    if (fillable && (!f || f.length > 1)) return true;
    return false;
  }
  if ('fills' in node) {
    const f = visiblePaints(node.fills);
    if (!f || f.length > 1) return true;
    if (f.length > 0 && 'strokes' in node && hasVisibleStroke(node)) return true;
  }
  return false;
}

function inspectNodeImagePaints(
  node: SceneNode,
  at: string,
  visit: (paint: ImagePaint, paintAt: string, paintKey: string) => void,
) {
  const walkPaints = (paints: unknown, paintAt: string, slotPrefix: string) => {
    if (!Array.isArray(paints)) return;
    const visibleCount = paints.reduce((acc: number, p) => acc + (p && (p as Paint).visible !== false ? 1 : 0), 0);
    for (let i = 0; i < paints.length; i++) {
      const p = paints[i] as Paint | undefined;
      if (!p || p.visible === false || p.type !== 'IMAGE') continue;
      if (visibleCount > 1 && (p.opacity ?? 1) === 0) continue;
      visit(p, paintAt + '/' + i, node.id + '\0' + slotPrefix + '\0' + i);
    }
  };
  if ('fills' in node && Array.isArray(node.fills)) walkPaints(node.fills, at + '/fills', 'fills');
  if ('strokes' in node && Array.isArray(node.strokes) &&
      !(typeof (node as MinimalStrokesMixin).strokeWeight === 'number' && (node as MinimalStrokesMixin).strokeWeight === 0)) {
    walkPaints(node.strokes, at + '/strokes', 'strokes');
  }
  if (node.type === 'VECTOR') {
    const regions = node.vectorNetwork.regions ?? [];
    for (let ri = 0; ri < regions.length; ri++) {
      walkPaints(regions[ri].fills, at + '/regions/' + ri + '/fills', 'region\0' + ri + '\0fills');
    }
  }
  if (node.type === 'TEXT' && node.characters.length <= EXCHANGE_LIMITS.textUnitsPerLayer && typeof node.getStyledTextSegments === 'function') {
    const segs = safeRead(() => node.getStyledTextSegments(['fills']), []);
    for (let si = 0; si < segs.length; si++) {
      walkPaints(segs[si].fills, at + '/segments/' + si + '/fills', 'seg\0' + si + '\0fills');
    }
  }
}

async function auditSubtreeForIsolation(
  root: SceneNode,
  api: PluginAPI,
  path: string,
  baseDepth: number,
  state: {
    countedSceneNodes: Set<SceneNode>;
    countedTextNodes: Set<TextNode>;
    countedImagePaintKeys: Set<string>;
    getCount: () => number;
    addCount: (n: number) => void;
    getTextUnits: () => number;
    addTextUnits: (n: number) => void;
    getRuns: () => number;
    addRuns: (n: number) => void;
    getImageRefs: () => number;
    addImageRefs: (n: number) => void;
    ensureHashValidated: (imageHash: string, paintAt: string, layerName: string) => Promise<Diagnostic[]>;
  },
): Promise<Diagnostic[]> {
  const issues: Diagnostic[] = [];
  let visited = 0;
  const auditTextNode = (textNode: TextNode, textAt: string) => {
    const alreadyCounted = state.countedTextNodes.has(textNode);
    const len = textNode.characters.length;
    if (len > EXCHANGE_LIMITS.textUnitsPerLayer) {
      issues.push({ code: 'export.text-size', path: textAt, detail: 'textUnitsPerLayer', layerName: textNode.name });
    }
    let segCount = 0;
    let paraCount = 0;
    if (len <= EXCHANGE_LIMITS.textUnitsPerLayer && typeof textNode.getStyledTextSegments === 'function') {
      try {
        const segs = textNode.getStyledTextSegments([...TEXT_FIELDS]);
        segCount = segs.length;
        if (segCount > EXCHANGE_LIMITS.runsPerLayer) {
          issues.push({ code: 'export.text-size', path: textAt, detail: 'runsPerLayer', layerName: textNode.name });
        }
      } catch (e) {
        issues.push({ ...asDiagnostic(e), path: textAt, layerName: textNode.name });
      }
      try {
        const paras = readLists(api, textNode, textAt);
        paraCount = paras.length;
      } catch (e) {
        const d = asDiagnostic(e);
        if (d.code === 'export.text-size') {
          issues.push({ ...d, path: textAt, layerName: textNode.name });
        } else {
          // Conservative paragraph count when readLists throws export.unsupported or export.list-ranges
          const allParas = textParagraphs(textNode.characters).filter(p => p.start !== p.nextStart);
          const listSegs = safeRead(
            () => textNode.getStyledTextSegments(['listOptions']).filter(s => s.listOptions?.type !== 'NONE'),
            undefined,
          );
          if (listSegs === undefined) {
            paraCount = allParas.length;
          } else {
            paraCount = allParas.filter(p => {
              const pEnd = p.start === p.end ? p.nextStart : p.end;
              return listSegs.some(s => s.start < pEnd && s.end > p.start);
            }).length;
          }
        }
      }
      if (segCount + paraCount > EXCHANGE_LIMITS.runsPerLayer) {
        issues.push({ code: 'export.text-size', path: textAt, detail: 'runsPerLayer', layerName: textNode.name });
      }
    }
    if (!alreadyCounted) {
      state.countedTextNodes.add(textNode);
      state.addTextUnits(len);
      state.addRuns(segCount + paraCount);
      if (state.getTextUnits() > EXCHANGE_LIMITS.textUnits || state.getRuns() > EXCHANGE_LIMITS.runs) {
        issues.push({ code: 'export.text-size', path: textAt, detail: 'document text budget', layerName: textNode.name });
      }
    }
  };
  const walk = async (node: SceneNode, at: string, depth: number) => {
    if (++visited > LIMITS.nodes || depth > EXCHANGE_LIMITS.groupDepth) {
      issues.push({ code: 'export.node-budget', path: at, layerName: node.name });
      return;
    }
    if (!state.countedSceneNodes.has(node)) {
      state.countedSceneNodes.add(node);
      state.addCount(1);
    }
    if (state.getCount() > LIMITS.nodes) {
      issues.push({ code: 'export.node-budget', path: at, layerName: node.name });
      return;
    }
    if (node !== root && !node.visible) {
      issues.push({ code: 'export.hidden-layer', path: at + '/visible', detail: 'hidden descendant', layerName: node.name });
      return;
    }
    if ('blendMode' in node && node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') {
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
        const body = clipChild(node, at);
        auditTextNode(body, at);
      } catch (e) {
        issues.push({ ...asDiagnostic(e), path: at, layerName: node.name });
      }
    }
    if (node.type === 'TEXT') {
      auditTextNode(node, at);
    }
    const imagePaints: { paint: ImagePaint; paintAt: string; paintKey: string }[] = [];
    inspectNodeImagePaints(node, at, (paint, paintAt, paintKey) => imagePaints.push({ paint, paintAt, paintKey }));
    for (const { paint, paintAt, paintKey } of imagePaints) {
      if (!paint.imageHash || !api.getImageByHash(paint.imageHash)) {
        issues.push({ code: 'export.image-missing', path: paintAt, layerName: node.name });
      } else {
        if (!state.countedImagePaintKeys.has(paintKey)) {
          state.countedImagePaintKeys.add(paintKey);
          state.addImageRefs(1);
          if (state.getImageRefs() > EXCHANGE_LIMITS.imageReferences) {
            issues.push({ code: 'export.asset-budget', path: paintAt, layerName: node.name });
          }
        }
        const hashIssues = await state.ensureHashValidated(paint.imageHash, paintAt, node.name);
        if (hashIssues.length) issues.push(...hashIssues);
      }
    }
    if ('children' in node) {
      for (let i = 0; i < node.children.length; i++) {
        await walk(node.children[i], at + '/children/' + i, depth + 1);
      }
    }
  };
  await walk(root, path, baseDepth);
  return issues;
}

function areBoundingBoxesDisjoint(children: readonly SceneNode[]): boolean {
  const boxes: { x: number; y: number; width: number; height: number }[] = [];
  for (const child of children) {
    if (!child.visible) continue;
    const renderBox = 'absoluteRenderBounds' in child ? child.absoluteRenderBounds : null;
    let box: { x: number; y: number; width: number; height: number } | null = null;
    if (renderBox && [renderBox.x, renderBox.y, renderBox.width, renderBox.height].every(Number.isFinite)) {
      box = { x: renderBox.x, y: renderBox.y, width: renderBox.width, height: renderBox.height };
    } else {
      if (hasVisibleEffects(child) || child.type === 'TEXT') return false;
      const bbox = 'absoluteBoundingBox' in child ? child.absoluteBoundingBox : null;
      if (!bbox || ![bbox.x, bbox.y, bbox.width, bbox.height].every(Number.isFinite)) return false;
      let outset = 0;
      if ('strokes' in child && hasVisibleStroke(child)) {
        if (typeof child.strokeWeight !== 'number' || !Number.isFinite(child.strokeWeight)) return false;
        const join = 'strokeJoin' in child ? child.strokeJoin : 'MITER';
        if (child.type === 'VECTOR' || child.type === 'POLYGON' || child.type === 'STAR') return false;
        const t = child.absoluteTransform;
        const nonAxisAligned = Math.abs(t[0][1]) > 1e-5 || Math.abs(t[1][0]) > 1e-5;
        if (join === 'MITER' && nonAxisAligned) return false;
        const align = 'strokeAlign' in child ? child.strokeAlign : 'CENTER';
        outset = child.strokeWeight * (align === 'OUTSIDE' ? 1 : align === 'CENTER' ? 0.5 : 0);
      }
      box = {
        x: bbox.x - outset,
        y: bbox.y - outset,
        width: bbox.width + 2 * outset,
        height: bbox.height + 2 * outset,
      };
    }
    boxes.push(box);
  }
  if (boxes.length <= 1) return true;
  boxes.sort((a, b) => a.x - b.x);
  const tol = 1e-3;
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    const aRight = a.x + a.width - tol;
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (b.x >= aRight) break;
      const overlapX = aRight > b.x && b.x + b.width - tol > a.x;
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

type PlannedFallback = {
  frameIndex: number;
  rootFrame: FrameNode;
  scene: SceneNode;
  toCanvas: Matrix;
  path: string;
  depth: number;
  inheritedOpacity: number;
  parentList: Node[];
  slotIndex: number;
  visitOrder: number;
  diagOrder: number;
  errors: Diagnostic[];
  phase: 0 | 2;
  losesTextEditability?: boolean;
  subtreeDigest?: string;
  minW?: number;
  minH?: number;
  maxW?: number;
  maxH?: number;
  minPx?: number;
};

type SlotTarget = {
  frameIndex: number;
  rootFrame: FrameNode;
  scene: SceneNode;
  isRoot: boolean;
  toCanvas: Matrix;
  path: string;
  depth: number;
  visitOrder: number;
  inheritedOpacity: number;
  parentList: Node[];
  slotIndex: number;
  failed?: boolean;
};

export function reprojectImageMatrix(
  meta: Pick<PendingImageMeta, 'origW' | 'origH' | 'paintMode' | 'paintRotation' | 'rawTransform' | 'box' | 'maskRelTransform'>,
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
  { series = false, name, normalizeRaster, rasterFallback = 'off', onProgress }: {
    series?: boolean;
    name?: string;
    normalizeRaster?: NormalizeRaster;
    rasterFallback?: 'off' | 'apply' | { approvedFingerprint: string };
    onProgress?: (done: number, total: number) => void;
  } = {},
) {
  const collectPlaceholders = rasterFallback !== 'off';
  const started = Date.now();
  if (!selection.length || selection.length > (series ? EXCHANGE_LIMITS.slides : EXCHANGE_LIMITS.documents)) {
    throw new GateError('export.selection');
  }
  if (new Set(selection.map(frame => frame.id)).size !== selection.length) {
    throw new GateError('export.selection');
  }
  if (series && selection.some(frame => frame.type === 'FRAME' && typeof frame.getPluginData === 'function' && frame.getPluginData(TEMPLATE_FRAME) === '1')) {
    throw new GateError('export.series-template');
  }

  let mutatedByEvent = false;
  const onMutation = () => { mutatedByEvent = true; };
  const watchedPage = api.currentPage as unknown as {
    on?: (type: string, cb: () => void) => void;
    off?: (type: string, cb: () => void) => void;
  } | undefined;
  const apiEvents = api as unknown as {
    on?: (type: string, cb: () => void) => void;
    off?: (type: string, cb: () => void) => void;
  };
  let pageSubscribed = false;
  let styleSubscribed = false;
  if (typeof watchedPage?.on === 'function') {
    try { watchedPage.on('nodechange', onMutation); pageSubscribed = true; } catch { /* ignore */ }
  }
  if (typeof apiEvents.on === 'function') {
    try { apiEvents.on('stylechange', onMutation); styleSubscribed = true; } catch { /* ignore */ }
  }

  try {
  const fonts = exportFontChecks(api);
  const hashMeta = new Map<string, { path: string; layerName: string }>();
  const pendingImageMeta = new WeakMap<Shape, PendingImageMeta>();
  const slotTargets = new WeakMap<Node, SlotTarget>();
  const placeholderNodes = new WeakSet<Node>();
  const frameAuditSets = selection.map(() => ({
    countedSceneNodes: new Set<SceneNode>(),
    countedTextNodes: new Set<TextNode>(),
    countedImagePaintKeys: new Set<string>(),
  }));
  const bindSlotTarget = (node: Node, target: SlotTarget) => {
    if (slotTargets.has(node)) return;
    slotTargets.set(node, target);
    if (node.kind === 'group') {
      for (const child of node.children) bindSlotTarget(child, target);
    }
  };
  const plannedFallbacks: PlannedFallback[] = [];
  const diagnostics: ExportWarning[] = [];
  const orderedBlockers: { order: number; hard: boolean; diagnostic: Diagnostic }[] = [];
  const blockers: Diagnostic[] = [];
  const fallbackCandidates: RasterFallbackCandidate[] = [];
  let hasHardBlockers = false;
  let omittedBlockers = 0;
  let visitSeq = 0;
  let diagSeq = 0;

  const record = (error: unknown, path: string, layerName?: string, markHard = true, order = diagSeq++) => {
    const diagnostic: Diagnostic = (error && typeof error === 'object' && !(error instanceof Error) && 'code' in error && typeof (error as Diagnostic).code === 'string')
      ? (error as Diagnostic)
      : asDiagnostic(error);
    if (markHard) hasHardBlockers = true;
    orderedBlockers.push({
      order,
      hard: markHard || isHardBlockerCode(diagnostic.code),
      diagnostic: { ...diagnostic, path: diagnostic.path || path, layerName: diagnostic.layerName ?? layerName },
    });
  };
  const flushBlockers = () => {
    blockers.length = 0;
    omittedBlockers = 0;
    const sorted = [...orderedBlockers].sort((a, b) => {
      if (orderedBlockers.length > LIMITS.diagnostics && a.hard !== b.hard) return a.hard ? -1 : 1;
      return a.order - b.order;
    });
    const limit = sorted.length <= LIMITS.diagnostics ? LIMITS.diagnostics : LIMITS.diagnostics - 1;
    for (const item of sorted) {
      if (blockers.length < limit) blockers.push(item.diagnostic);
      else omittedBlockers++;
    }
  };
  let initialSelectionDigest = '';
  const requireCompatible = () => {
    flushBlockers();
    if (omittedBlockers) blockers.push({ code: 'export.more-errors', path: '', detail: String(omittedBlockers) });
    if (blockers.length) {
      const hard = hasHardBlockers || fallbackCandidates.length === 0 ||
        blockers.some(b => isHardBlockerCode(b.code));
      const token = hard ? undefined : fallbackConsentFingerprint(fallbackCandidates, initialSelectionDigest);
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
  const createPlaceholderNode = (scene: SceneNode, inheritedOpacity: number): Node => {
    const placeholder: Node = {
      id: scene.id, name: packetName(scene.name), kind: 'rect', visible: true, locked: scene.locked,
      opacity: inheritedOpacity, w: Math.max(0.01, scene.width), h: Math.max(0.01, scene.height),
      transform: [[1, 0, 0], [0, 1, 0]],
    };
    placeholderNodes.add(placeholder);
    return placeholder;
  };
  const writeRecovery = recoveryWriter();
  let count = 0, textUnits = 0, runs = 0, imageReferences = 0;

  let documentList: Document[];
  try {
  documentList = selection.flatMap((frame, index) => {
    const frameIndex = index;
    const frameAudit = frameAuditSets[frameIndex];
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

    const registerImageHash = (main: ImagePaint, at: string, layerName: string, paintKeys: readonly string[]) => {
      if (!main.imageHash) return reject(at, 'missing image hash');
      if (!hashMeta.has(main.imageHash)) hashMeta.set(main.imageHash, { path: at, layerName });
      if (paintKeys.length > 0) {
        let addedAny = false;
        for (const k of paintKeys) {
          if (!frameAudit.countedImagePaintKeys.has(k)) {
            frameAudit.countedImagePaintKeys.add(k);
            addedAny = true;
          }
        }
        if (addedAny && ++imageReferences > EXCHANGE_LIMITS.imageReferences) {
          throw new GateError('export.asset-budget', at);
        }
      } else if (++imageReferences > EXCHANGE_LIMITS.imageReferences) {
        throw new GateError('export.asset-budget', at);
      }
      return main.imageHash;
    };

    const readImage = (
      main: ImagePaint,
      at: string,
      layerName: string,
      origW: number,
      origH: number,
      box?: VectorBox,
      maskRelTransform?: Matrix,
      paintKeys: readonly string[] = [],
      insideTentativeContainer = false,
    ): { image: ImageRef; pending?: PendingImageMeta } => {
      if (!main.imageHash || main.scaleMode === 'TILE' || !zeroNoiseFilters(main.filters)) {
        return reject(at, 'image paint parameters');
      }
      const normRot = main.scaleMode === 'CROP' ? 0 : (((main.rotation ?? 0) % 360) + 360) % 360;
      if (normRot !== 0 && normRot !== 90 && normRot !== 180 && normRot !== 270) {
        return reject(at, 'image rotation');
      }
      const boxDiffers = Boolean(box) && (
        Math.abs(box!.x) > 1e-5 || Math.abs(box!.y) > 1e-5 ||
        Math.abs(box!.w - origW) > 1e-5 || Math.abs(box!.h - origH) > 1e-5
      );
      const needsCropMatrix = main.scaleMode === 'CROP' || normRot !== 0 || boxDiffers || Boolean(maskRelTransform);
      const hash = registerImageHash(main, at, layerName, paintKeys);
      let rawTransform: Matrix | undefined;
      if (main.scaleMode === 'CROP') {
        if (!main.imageTransform) throw new GateError('export.crop', at, 'missing matrix');
        try { rawTransform = inverse(main.imageTransform); }
        catch { throw new GateError('export.crop', at, 'degenerate matrix'); }
      }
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

    const buildContainerCorner = (scene: Container, w: number, h: number, at: string): {
      corner: number;
      mixedVector: { vector: NonNullable<Shape['vector']>; box: VectorBox } | undefined;
      radii: [number, number, number, number] | undefined;
    } => {
      if (typeof scene.cornerRadius === 'number' && !scene.cornerSmoothing) {
        const corner = Math.min(Math.max(0, scene.cornerRadius), w / 2, h / 2);
        return { corner, mixedVector: undefined, radii: undefined };
      }
      let radii: [number, number, number, number];
      if (typeof scene.cornerRadius === 'number') {
        if (!Number.isFinite(scene.cornerRadius) || scene.cornerRadius < 0) {
          throw new GateError('export.unsupported', at + '/cornerRadius', 'invalid corner radii', scene.name);
        }
        radii = [scene.cornerRadius, scene.cornerRadius, scene.cornerRadius, scene.cornerRadius];
      } else {
        radii = [scene.topLeftRadius, scene.topRightRadius, scene.bottomRightRadius, scene.bottomLeftRadius];
        if (!radii.every(r => typeof r === 'number' && Number.isFinite(r) && r >= 0)) {
          throw new GateError('export.unsupported', at + '/cornerRadius', 'invalid corner radii', scene.name);
        }
      }
      return { corner: 0, mixedVector: readMixedCornersRect(w, h, radii, scene, at + '/cornerRadius'), radii };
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
      paintKeys: readonly string[] = [],
      insideTentativeContainer = false,
    ): Shape => {
      let gradient, fill, image: ImageRef | undefined, pending: PendingImageMeta | undefined;
      if (paint.type === 'IMAGE') {
        const res = readImage(paint, at, layerName, origW, origH, box, maskRelTransform, paintKeys, insideTentativeContainer);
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

    const decorate = (scene: Container, at: string, transform: Shape['transform'], w: number, h: number, root = false, inheritedOpacity = 1, insideTentativeContainer = false) => {
      try {
        const fillEntries = indexedVisiblePaints(scene.fills);
        if (!fillEntries) return reject(at + '/fills', 'mixed paints');
        const fillList = fillEntries.map(e => e.paint);
        const outline = isSimpleSolidStroke(scene, at + '/strokes');
        const effectiveOpacity = root ? 1 : scene.opacity * inheritedOpacity;
        const hasChildren = !root && scene.children.length > 0;
        if (!root && effectiveOpacity < 1 && (fillList.length > 1 || (fillList.length > 0 && (outline || hasChildren)) || (outline && hasChildren))) {
          throw new GateError('export.group-opacity', at + '/opacity', String(scene.opacity));
        }
        const before: Shape[] = [], after: Shape[] = [];
        const base = { kind: 'rect' as const, visible: true, locked: scene.locked, opacity: root ? 1 : effectiveOpacity, w, h, transform };
        const { corner, mixedVector, radii } = (fillList.length || outline)
          ? buildContainerCorner(scene, w, h, at)
          : { corner: 0, mixedVector: undefined, radii: undefined };
        let background: Solid | undefined;
        if (fillEntries.length === 1) {
          const { paint: main, rawIndex } = fillEntries[0];
          if (main.blendMode && main.blendMode !== 'NORMAL') return reject(at + '/fills', 'paint stack or blend');
          if (root && !corner && !mixedVector && main.type === 'SOLID' && scene.visible) {
            background = solid(main, at + '/fills');
          } else {
            const id = scene.id + ':fill', name = packetName(scene.name + ' · фон');
            const shapeBase: Omit<Shape, 'fill' | 'gradient' | 'image'> = mixedVector
              ? { ...base, id, name, kind: 'vector', vector: mixedVector.vector, w: mixedVector.box.w, h: mixedVector.box.h,
                  transform: multiply(transform, [[1, 0, mixedVector.box.x], [0, 1, mixedVector.box.y]]) }
              : { ...base, id, name, corner };
            before.push(buildShapeFromPaint(shapeBase,
              main, at + '/fills', scene.name, w, h, mixedVector ? mixedVector.box : undefined, undefined, scene,
              [scene.id + '\0fills\0' + rawIndex], insideTentativeContainer));
          }
        } else if (fillEntries.length > 1) {
          if (fillList.some(p => p.blendMode && p.blendMode !== 'NORMAL')) return reject(at + '/fills', 'paint stack or blend');
          fillEntries.forEach(({ paint: main, rawIndex }, fi) => {
            const id = scene.id + ':fill:' + fi, name = packetName(scene.name + ' · фон ' + (fi + 1));
            const shapeBase: Omit<Shape, 'fill' | 'gradient' | 'image'> = mixedVector
              ? { ...base, id, name, kind: 'vector', vector: mixedVector.vector, w: mixedVector.box.w, h: mixedVector.box.h,
                  transform: multiply(transform, [[1, 0, mixedVector.box.x], [0, 1, mixedVector.box.y]]) }
              : { ...base, id, name, corner };
            before.push(buildShapeFromPaint(shapeBase,
              main, at + '/fills/' + fi, scene.name, w, h, mixedVector ? mixedVector.box : undefined, undefined, scene,
              [scene.id + '\0fills\0' + rawIndex], insideTentativeContainer));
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
          const strokeId = scene.id + ':stroke', strokeName = packetName(scene.name + ' · обводка');
          if (!mixedVector) {
            if (scene.strokeAlign === 'INSIDE') {
              if (corner > 0 && corner < offset - 1e-4) {
                throw new GateError('export.stroke', at + '/strokes', 'inside stroke radius exceeds corner');
              }
              if (corner === 0 && scene.strokeJoin !== 'MITER') {
                throw new GateError('export.stroke', at + '/strokes', 'sharp inside stroke join');
              }
              if (corner > 0 && Math.abs(corner - offset) <= 1e-4 && scene.strokeJoin !== 'ROUND') {
                throw new GateError('export.stroke', at + '/strokes', 'inside stroke tangent join');
              }
            }
            if (scene.strokeAlign === 'OUTSIDE' && corner === 0 && scene.strokeJoin !== 'MITER') {
              throw new GateError('export.stroke', at + '/strokes', 'sharp outside stroke join');
            }
            const strokeCorner = corner === 0 ? 0 : clampedCorner(corner - offset, sw, sh);
            after.push({ ...base, id: strokeId, name: strokeName, w: sw, h: sh,
              transform: multiply(transform, [[1, 0, offset], [0, 1, offset]]), corner: strokeCorner, stroke });
          } else if (scene.strokeAlign === 'CENTER') {
            after.push({
              ...base, id: strokeId, name: strokeName, kind: 'vector',
              vector: mixedVector.vector, w: mixedVector.box.w, h: mixedVector.box.h,
              transform: multiply(transform, [[1, 0, mixedVector.box.x], [0, 1, mixedVector.box.y]]), stroke,
            });
          } else {
            const align = scene.strokeAlign === 'INSIDE' ? 'INSIDE' : 'OUTSIDE';
            const strokeVec = buildMixedOffsetStrokeVector(
              w, h, sw, sh, offset, align, scene.strokeJoin, radii!, Boolean(scene.cornerSmoothing), at,
            );
            after.push({
              ...base, id: strokeId, name: strokeName, kind: 'vector',
              vector: strokeVec.vector, w: strokeVec.box.w, h: strokeVec.box.h,
              transform: multiply(transform, [[1, 0, offset + strokeVec.box.x], [0, 1, offset + strokeVec.box.y]]), stroke,
            });
          }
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

    const tryNativeMaskPair = (children: readonly SceneNode[], at: string, inheritedOpacity: number, insideTentativeContainer = false): Node | undefined => {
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

      const photoPaintEntries = indexedVisiblePaints(photoNode.fills);
      if (!photoPaintEntries || photoPaintEntries.length !== 1 || photoPaintEntries[0].paint.type !== 'IMAGE') return undefined;
      const imgPaint = photoPaintEntries[0].paint;
      const imgRawIndex = photoPaintEntries[0].rawIndex;
      if (imgPaint.scaleMode === 'TILE' || !zeroNoiseFilters(imgPaint.filters)) return undefined;

      const maskTransform = normalizeRigid(multiply(toCanvas, maskNode.absoluteTransform), maskNode.width, maskNode.height);
      const photoTransform = normalizeRigid(multiply(toCanvas, photoNode.absoluteTransform), photoNode.width, photoNode.height);
      if (!maskTransform || !photoTransform) return undefined;

      const maskRelTransform = multiply(inverse(maskTransform), photoTransform);
      const common = {
        id: photoNode.id, name: packetName(photoNode.name), locked: photoNode.locked || maskNode.locked, visible: true,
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

      if (targetBox) {
        const shiftedMaskTransform = multiply(maskTransform, [[1, 0, targetBox.x], [0, 1, targetBox.y]]);
        const shiftedInPhoto = multiply(inverse(photoTransform), shiftedMaskTransform);
        if (!cornersInsideBox(shiftedInPhoto, targetBox.w, targetBox.h, photoNode.width, photoNode.height)) return undefined;
      } else {
        const maskInPhoto = multiply(inverse(photoTransform), maskTransform);
        if (!cornersInsideBox(maskInPhoto, maskNode.width, maskNode.height, photoNode.width, photoNode.height)) return undefined;
      }
      const relToMask = targetBox
        ? multiply([[1, 0, -targetBox.x], [0, 1, -targetBox.y]], maskRelTransform)
        : maskRelTransform;
      return buildShapeFromPaint(shapeBase, imgPaint, at + '/image', photoNode.name, photoNode.width, photoNode.height, undefined, relToMask, photoNode, [photoNode.id + '\0fills\0' + imgRawIndex], insideTentativeContainer);
    };

    const tryNestedClipFramePhoto = (scene: Container, at: string, inheritedOpacity: number, insideTentativeContainer = false): Shape | undefined => {
      if (scene.type !== 'FRAME' || !scene.clipsContent || scene.opacity !== 1) return undefined;
      const fList = visiblePaints(scene.fills);
      if (!fList || fList.length > 0 || hasVisibleStroke(scene) || hasVisibleEffects(scene)) return undefined;
      if (scene.children.length !== 1) return undefined;
      const child = scene.children[0];
      if (!child.visible || child.type !== 'RECTANGLE' || child.isMask) return undefined;
      if (child.cornerRadius !== 0 || child.cornerSmoothing || hasVisibleStroke(child) || hasVisibleEffects(child)) return undefined;
      if ('blendMode' in child && child.blendMode !== 'NORMAL' && child.blendMode !== 'PASS_THROUGH') return undefined;
      const childPaintEntries = indexedVisiblePaints(child.fills);
      if (!childPaintEntries || childPaintEntries.length !== 1 || childPaintEntries[0].paint.type !== 'IMAGE') return undefined;
      const imgPaint = childPaintEntries[0].paint;
      const imgRawIndex = childPaintEntries[0].rawIndex;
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
      if (scene.cornerSmoothing && !readFillGeometryPaths(scene, at)) return undefined;
      if (typeof scene.cornerRadius !== 'number') {
        const radii = [scene.topLeftRadius, scene.topRightRadius, scene.bottomRightRadius, scene.bottomLeftRadius];
        if (!radii.every(r => typeof r === 'number' && Number.isFinite(r) && r >= 0)) return undefined;
      }
      const { corner, mixedVector } = buildContainerCorner(scene, scene.width, scene.height, at);
      const shapeBase: Omit<Shape, 'fill' | 'gradient' | 'image'> = mixedVector
        ? { ...common, kind: 'vector', w: mixedVector.box.w, h: mixedVector.box.h, vector: mixedVector.vector,
            transform: multiply(frameT, [[1, 0, mixedVector.box.x], [0, 1, mixedVector.box.y]]) }
        : { ...common, kind: 'rect', w: scene.width, h: scene.height, corner, transform: frameT };
      const relFinal = mixedVector ? multiply([[1, 0, -mixedVector.box.x], [0, 1, -mixedVector.box.y]], rel) : rel;
      return buildShapeFromPaint(shapeBase, imgPaint, at + '/image', child.name, child.width, child.height, undefined, relFinal, child, [child.id + '\0fills\0' + imgRawIndex], insideTentativeContainer);
    };

    const handleSceneFallback = (
      scene: SceneNode,
      at: string,
      depth: number,
      visitOrder: number,
      inheritedOpacity: number,
      parentList: Node[],
      localErrors: Diagnostic[],
      diagStart: number,
    ) => {
      // Discard warnings from abandoned native attempt
      diagnostics.length = diagStart;
      if (localErrors.some(e => isHardBlockerCode(e.code)) || !canIsolateForRaster(scene, false, localErrors)) {
        for (const err of localErrors) record(err, err.path, err.layerName);
        return;
      }
      const slotIndex = parentList.length;
      parentList.push(createPlaceholderNode(scene, inheritedOpacity));
      plannedFallbacks.push({
        frameIndex,
        rootFrame: frame,
        scene,
        toCanvas,
        path: at,
        depth,
        inheritedOpacity,
        parentList,
        slotIndex,
        visitOrder,
        diagOrder: diagSeq++,
        errors: localErrors,
        phase: 0,
      });
    };

    const visit = (scene: SceneNode, at: string, depth: number, inheritedOpacity: number, parentList: Node[], insideTentativeContainer = false): void => {
      const visitOrder = visitSeq++;
      const localErrors: Diagnostic[] = [];
      const diagStart = diagnostics.length;
      const localRecord: ReportBlocker = (error, errPath, errName) => {
        const d = asDiagnostic(error);
        localErrors.push({ ...d, path: d.path || errPath, layerName: d.layerName ?? errName ?? scene.name });
      };
      const shouldStopForContainerFallback = () =>
        localErrors.length > 0 && canIsolateForRaster(scene, false, localErrors);
      try {
        const result = readLayer(scene, at, depth, inheritedOpacity, localRecord, shouldStopForContainerFallback, () => localErrors.length > 0, insideTentativeContainer);
        if (localErrors.length) {
          handleSceneFallback(scene, at, depth, visitOrder, inheritedOpacity, parentList, localErrors, diagStart);
          return;
        }
        if (result) {
          const slotIndex = parentList.length;
          parentList.push(result);
          bindSlotTarget(result, { frameIndex, rootFrame: frame, scene, isRoot: false, toCanvas, path: at, depth, visitOrder, inheritedOpacity, parentList, slotIndex });
        }
      } catch (error) {
        if (!(error instanceof GateError) || ['export.node-budget', 'export.asset-budget', 'export.text-size'].includes(error.code)) {
          throw error;
        }
        localRecord(error, error.path || at, error.layerName ?? scene.name);
        handleSceneFallback(scene, at, depth, visitOrder, inheritedOpacity, parentList, localErrors, diagStart);
      }
    };

    const readLayer = (
      scene: SceneNode,
      at: string,
      depth: number,
      inheritedOpacity: number,
      localRecord: ReportBlocker,
      shouldStopForContainerFallback: () => boolean,
      hasLocalErrors: () => boolean,
      insideTentativeContainer = false,
    ): Node => {
      if (!frameAudit.countedSceneNodes.has(scene)) {
        frameAudit.countedSceneNodes.add(scene);
        count++;
      }
      if (count > LIMITS.nodes || depth > EXCHANGE_LIMITS.groupDepth) throw new GateError('export.node-budget', at);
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

        // Priority 2: 1-to-1 photo mask group (check !hasLocalErrors() and scene.opacity === 1 BEFORE registering assets)
        if (!hasLocalErrors() && scene.opacity === 1) {
          const maskPair = tryNativeMaskPair(scene.children, at, inheritedOpacity, insideTentativeContainer);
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
          visit(scene.children[i], at + '/children/' + i, depth + 1, childOpacity, children, insideTentativeContainer);
        }
        return { ...common, kind: 'group', children };
      }

      const clipped = scene.type === 'FRAME' && scene.getPluginData(CLIP_TEXT_BOX) === '1';
      if (isContainer(scene) && !clipped) {
        // Priority 2: nested clipping frame wrapping a single overflowing photo
        if (!hasLocalErrors()) {
          const photoClip = tryNestedClipFramePhoto(scene, at, inheritedOpacity, insideTentativeContainer);
          if (photoClip) return photoClip;
        }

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
          const hasStroke = hasVisibleStroke(scene);
          const hasDecor = (fillList?.length ?? 1) > 0 || hasStroke;
          const emptySingleDecor = scene.children.length === 0 && !hasVisibleEffects(scene) &&
            (fillList?.length ?? 2) + (hasStroke ? 1 : 0) <= 1;
          if (emptySingleDecor || (!hasDecor && areBoundingBoxesDisjoint(scene.children) && scene.children.every(c => !maySplitIntoOverlappingLayers(c)))) {
            childOpacity = inheritedOpacity * scene.opacity;
          } else {
            localRecord(new GateError('export.group-opacity', at + '/opacity', String(scene.opacity)), at, scene.name);
          }
        }
        if (shouldStopForContainerFallback()) return { ...common, kind: 'group', children: [] };
        const transform = projectRigidTransform(multiply(toCanvas, scene.absoluteTransform), scene.width, scene.height, at);
        const { before, after } = decorate(scene, at, transform, scene.width, scene.height, false, inheritedOpacity, insideTentativeContainer);
        const childTentative = insideTentativeContainer || before.some(s => pendingImageMeta.has(s));
        const children: Node[] = [...before];
        for (let i = 0; i < scene.children.length; i++) {
          visit(scene.children[i], at + '/children/' + i, depth + 1, childOpacity, children, childTentative);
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
        if (!frameAudit.countedTextNodes.has(body)) {
          frameAudit.countedTextNodes.add(body);
          textUnits += text.value.length;
          runs += text.runs.length + (text.paragraphs?.length ?? 0);
        }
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
      const fillEntries = scene.type === 'LINE' ? [] : isMixedVectorFills ? [] : indexedVisiblePaints(scene.fills);
      if (!fillEntries) return reject(at + '/fill', 'mixed paints');
      const fillList = fillEntries.map(e => e.paint);
      if (fillList.some(p => p.blendMode && p.blendMode !== 'NORMAL')) return reject(at + '/fill', 'paint stack or blend');
      const hasMultiFill = fillEntries.length > 1;
      const main = fillEntries.length === 1 ? fillEntries[0].paint : undefined;
      const mainRawIndex = fillEntries.length === 1 ? fillEntries[0].rawIndex : undefined;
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
            (scene.type === 'ELLIPSE' && (scene.arcData.innerRadius || scene.arcData.endingAngle - scene.arcData.startingAngle < 2 * Math.PI - 1e-5))) {
          throw new GateError('export.stroke', at + '/stroke', 'offset stroke requires uniform opaque shape without effects');
        }
        const offset = scene.strokeWeight * (scene.strokeAlign === 'INSIDE' ? .5 : -.5);
        const sw = leaf.w - 2 * offset, sh = leaf.h - 2 * offset;
        if (sw < 0.01 || sh < 0.01) throw new GateError('export.stroke', at + '/stroke', 'width exceeds shape');
        const align = scene.strokeAlign === 'INSIDE' ? 'INSIDE' : 'OUTSIDE';
        const isMixedRect = scene.type === 'RECTANGLE' && (typeof scene.cornerRadius !== 'number' || Boolean(scene.cornerSmoothing));
        const rectRadii: [number, number, number, number] | undefined = isMixedRect && scene.type === 'RECTANGLE'
          ? (typeof scene.cornerRadius === 'number'
              ? [scene.cornerRadius, scene.cornerRadius, scene.cornerRadius, scene.cornerRadius]
              : [scene.topLeftRadius, scene.topRightRadius, scene.bottomRightRadius, scene.bottomLeftRadius])
          : undefined;
        if (rectRadii && !rectRadii.every(r => typeof r === 'number' && Number.isFinite(r) && r >= 0)) {
          throw new GateError('export.unsupported', at + '/cornerRadius', 'invalid corner radii');
        }
        const baseCorner = scene.type === 'RECTANGLE' && !isMixedRect
          ? clampedCorner(scene.cornerRadius as number, leaf.w, leaf.h) : undefined;
        if (scene.type === 'RECTANGLE' && !isMixedRect && align === 'INSIDE') {
          if (baseCorner! > 0 && baseCorner! < offset - 1e-4) {
            throw new GateError('export.stroke', at + '/stroke', 'inside stroke radius exceeds corner');
          }
          if (baseCorner === 0 && scene.strokeJoin !== 'MITER') {
            throw new GateError('export.stroke', at + '/stroke', 'sharp inside stroke join');
          }
          if (baseCorner! > 0 && Math.abs(baseCorner! - offset) <= 1e-4 && scene.strokeJoin !== 'ROUND') {
            throw new GateError('export.stroke', at + '/stroke', 'inside stroke tangent join');
          }
        }
        if (scene.type === 'RECTANGLE' && !isMixedRect && align === 'OUTSIDE' && baseCorner === 0 && scene.strokeJoin !== 'MITER') {
          throw new GateError('export.stroke', at + '/stroke', 'sharp outside stroke join');
        }
        const strokeCorner = baseCorner === undefined ? undefined : (baseCorner === 0 ? 0 : clampedCorner(baseCorner - offset, sw, sh));
        const strokeSpec = readStroke(scene, outline, at + '/stroke', true, true);
        let strokeShape: Shape;
        if (isMixedRect && scene.type === 'RECTANGLE') {
          const strokeVec = buildMixedOffsetStrokeVector(
            leaf.w, leaf.h, sw, sh, offset, align, scene.strokeJoin, rectRadii!, Boolean(scene.cornerSmoothing), at,
          );
          strokeShape = {
            ...leaf, id: scene.id + ':stroke', name: packetName(scene.name + ' · обводка'),
            kind: 'vector', opacity: inheritedOpacity, w: strokeVec.box.w, h: strokeVec.box.h, vector: strokeVec.vector,
            transform: multiply(transform, [[1, 0, offset + strokeVec.box.x], [0, 1, offset + strokeVec.box.y]]),
            stroke: strokeSpec,
          };
        } else if (scene.type === 'ELLIPSE' && Math.min(sw, sh) < 2) {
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
        const fillVec = isMixedRect && scene.type === 'RECTANGLE'
          ? readMixedCornersRect(leaf.w, leaf.h, rectRadii!, scene, at + '/cornerRadius')
          : scene.type === 'ELLIPSE' && Math.min(leaf.w, leaf.h) < 2
            ? readTinyEllipse(leaf.w, leaf.h, at + '/fill', scene.name) : undefined;
        const fillChildren = fillEntries.map(({ paint: p, rawIndex }, fi) => buildShapeFromPaint(
          fillVec
            ? { ...leaf, id: fillEntries.length === 1 ? scene.id + ':fill' : scene.id + ':fill:' + fi,
                name: packetName(scene.name), kind: 'vector', opacity: inheritedOpacity,
                w: fillVec.box.w, h: fillVec.box.h, vector: fillVec.vector,
                transform: multiply(transform, [[1, 0, fillVec.box.x], [0, 1, fillVec.box.y]]) }
            : { ...leaf, id: fillEntries.length === 1 ? scene.id + ':fill' : scene.id + ':fill:' + fi,
                name: packetName(scene.name), kind: scene.type === 'ELLIPSE' ? 'ellipse' : 'rect',
                opacity: inheritedOpacity, ...(baseCorner !== undefined && { corner: baseCorner }) },
          p, at + '/fill', scene.name, leaf.w, leaf.h, fillVec?.box, undefined, scene,
          [scene.id + '\0fills\0' + rawIndex], insideTentativeContainer,
        ));
        count += fillChildren.length + 1;
        if (count > LIMITS.nodes) throw new GateError('export.node-budget', at);
        return { ...common, kind: 'group', children: [...fillChildren, strokeShape] };
      }

      // Multi-fill NORMAL paint stack on supported opaque shape without effects
      if (hasMultiFill) {
        if (scene.opacity !== 1 || inheritedOpacity !== 1 || hasEff) return reject(at + '/fill', 'paint stack or blend');
        if (scene.type !== 'RECTANGLE' && scene.type !== 'ELLIPSE' && scene.type !== 'VECTOR' &&
            scene.type !== 'POLYGON' && scene.type !== 'STAR' && scene.type !== 'BOOLEAN_OPERATION') {
          return reject(at + '/fill', 'paint stack on complex shape');
        }
        let stackKind: 'rect' | 'ellipse' | 'vector' = scene.type === 'ELLIPSE' ? 'ellipse' : 'rect';
        let stackCorner: number | undefined;
        let stackVec: { vector: NonNullable<Shape['vector']>; box: VectorBox } | undefined;
        let stackStrokeSpec: Shape['stroke'] | undefined;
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
        } else if (scene.type === 'POLYGON' || scene.type === 'STAR') {
          const res = readParametricVector(scene, at + '/vector');
          stackVec = { vector: res.vector, box: { x: res.dx, y: res.dy, w: res.w, h: res.h } };
          stackKind = 'vector';
        } else if (scene.type === 'BOOLEAN_OPERATION') {
          stackVec = readBooleanOperation(scene, at + '/vector');
          stackKind = 'vector';
        } else if (scene.type === 'VECTOR') {
          const closedNet = isClosedVectorNetwork(scene);
          stackStrokeSpec = outline && readStroke(scene, outline, at + '/stroke', false, closedNet);
          const vRes = readVectorShape(
            scene, true, Boolean(stackStrokeSpec),
            stackStrokeSpec ? (typeof scene.strokeCap === 'symbol' ? 'NONE' : (scene.strokeCap ?? 'NONE')) : 'NONE',
            stackStrokeSpec ? (scene.strokeJoin ?? 'MITER') : 'MITER',
            false, at + '/vector', false, Boolean(stackStrokeSpec?.dash),
          );
          if (vRes.kind !== 'vector' || !vRes.closed || vRes.dropFill) {
            return reject(at + '/fill', 'paint stack on complex shape');
          }
          stackVec = { vector: vRes.vector, box: vRes.box };
          stackKind = 'vector';
        }
        const stackBase = (id: string, name: string): Omit<Shape, 'fill' | 'gradient' | 'image'> => stackVec
          ? { ...leaf, id, name, kind: 'vector', opacity: 1, w: stackVec.box.w, h: stackVec.box.h, vector: stackVec.vector,
              transform: multiply(transform, [[1, 0, stackVec.box.x], [0, 1, stackVec.box.y]]) }
          : { ...leaf, id, name, kind: stackKind, opacity: 1, ...(stackCorner !== undefined && { corner: stackCorner }) };
        const stackChildren: Node[] = fillEntries.map(({ paint: p, rawIndex }, fi) => {
          const paintKeys = [scene.id + '\0fills\0' + rawIndex];
          if (scene.type === 'VECTOR' && p.type === 'IMAGE') {
            const regions = scene.vectorNetwork.regions ?? [];
            for (let ri = 0; ri < regions.length; ri++) {
              for (const rIdx of imagePaintRawIndices(regions[ri].fills)) {
                paintKeys.push(scene.id + '\0region\0' + ri + '\0fills\0' + rIdx);
              }
            }
          }
          return buildShapeFromPaint(
            stackBase(scene.id + ':fill:' + fi, packetName(scene.name + ' · ' + (fi + 1))),
            p, at + '/fill/' + fi, scene.name, leaf.w, leaf.h, stackVec?.box, undefined, scene,
            paintKeys, insideTentativeContainer,
          );
        });
        if (outline) {
          const strokeSpec = stackStrokeSpec ?? readStroke(scene, outline, at + '/stroke', false, true);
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
              const pEntry = part.fills ? oneIndexedPaint(part.fills, at + '/part/' + pi) : (part.hasFill && main ? { paint: main, rawIndex: mainRawIndex! } : undefined);
              const pPaintKeys: string[] = [];
              if (pEntry) {
                if (part.regionSources?.length) {
                  for (const src of part.regionSources) {
                    if (src.fills) {
                      const rIdx = imagePaintRawIndex(src.fills);
                      if (rIdx !== undefined) pPaintKeys.push(scene.id + '\0region\0' + src.regionIndex + '\0fills\0' + rIdx);
                    } else {
                      const nIdx = imagePaintRawIndex(scene.fills);
                      if (nIdx !== undefined) pPaintKeys.push(scene.id + '\0fills\0' + nIdx);
                    }
                  }
                } else {
                  pPaintKeys.push(scene.id + '\0fills\0' + pEntry.rawIndex);
                  const regions = scene.vectorNetwork.regions ?? [];
                  for (let ri = 0; ri < regions.length; ri++) {
                    const rIdx = imagePaintRawIndex(regions[ri].fills);
                    if (rIdx !== undefined) pPaintKeys.push(scene.id + '\0region\0' + ri + '\0fills\0' + rIdx);
                  }
                }
              }
              const outShape = pEntry
                ? buildShapeFromPaint(pBase, pEntry.paint, at + '/part/' + pi, scene.name, leaf.w, leaf.h, part.box, undefined, scene, pPaintKeys, insideTentativeContainer)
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
        const keys: string[] = mainRawIndex !== undefined ? [scene.id + '\0fills\0' + mainRawIndex] : [];
        if (scene.type === 'VECTOR') {
          const regions = scene.vectorNetwork.regions ?? [];
          for (let ri = 0; ri < regions.length; ri++) {
            const rIdx = imagePaintRawIndex(regions[ri].fills);
            if (rIdx !== undefined) keys.push(scene.id + '\0region\0' + ri + '\0fills\0' + rIdx);
          }
        }
        const res = readImage(effectiveMain, at + '/image', scene.name, leaf.w, leaf.h, box, undefined, keys, insideTentativeContainer);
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
        const isIdentityAxes = (matrix: Matrix) =>
          Math.abs(matrix[0][0] - 1) < 1e-5 && Math.abs(matrix[1][1] - 1) < 1e-5 &&
          Math.abs(matrix[0][1]) < 1e-5 && Math.abs(matrix[1][0]) < 1e-5;
        let axesMatch = isIdentityAxes(frame.absoluteTransform);
        let cursor: BaseNode | null = scene.parent;
        for (let steps = 0; axesMatch && cursor && steps < 1024; steps++) {
          if ('absoluteTransform' in cursor) {
            axesMatch = isIdentityAxes((cursor as SceneNode).absoluteTransform);
          }
          if (cursor === frame) break;
          cursor = cursor.parent;
        }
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
      bindSlotTarget(nodes[bi], { frameIndex, rootFrame: frame, scene: frame, isRoot: true, toCanvas, path, depth: 0, visitOrder: -1, inheritedOpacity: 1, parentList: nodes, slotIndex: bi });
    }
    for (let i = 0; i < frame.children.length; i++) {
      visit(frame.children[i], path + '/nodes/' + i, 0, 1, nodes);
    }
    nodes.push(...after);
    for (let ai = nodes.length - after.length; ai < nodes.length; ai++) {
      bindSlotTarget(nodes[ai], { frameIndex, rootFrame: frame, scene: frame, isRoot: true, toCanvas, path, depth: 0, visitOrder: -1, inheritedOpacity: 1, parentList: nodes, slotIndex: ai });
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
  } catch (error) {
    if (error instanceof GateError && ['export.node-budget', 'export.asset-budget', 'export.text-size'].includes(error.code)) {
      record(error, error.path || '/frames', error.layerName, true, -1);
      requireCompatible();
    }
    throw error;
  }

  if (series && documentList.length) {
    const [first] = documentList;
    const metadata = selection.map(frame =>
      frame.type === 'FRAME' && typeof frame.getPluginData === 'function' ? frame.getPluginData(SERIES_FRAME) : '');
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

  // Capture synchronous document snapshot right after Phase 0 read (before any async awaits)
  initialSelectionDigest = snapshotSelectionState(selection, series, name);
  if (initialSelectionDigest.startsWith('truncated:')) {
    record(new GateError('export.node-budget', '/frames', 'snapshot budget exceeded'), '/frames', undefined, true, -1);
    requireCompatible();
  }

  diagnostics.push(...await fonts.verify());
  checkpoint(signal);
  const readMs = Date.now() - started;
  const rasterStarted = Date.now();

  // Phase 1: Fetch, inspect, decode, and normalize referenced Figma image hashes
  const fetchedImages = new Map<string, { bytes: Uint8Array; contentSha: string; codec: 'png' | 'jpeg'; width: number; height: number }>();
  const normalizedImageWarnings = new Map<string, ExportWarning>();
  const hashValidationErrors = new Map<string, Diagnostic[]>();
  const validatedHashes = new Set<string>();
  const guaranteedUniqueShas = new Set<string>();
  let rawInputBytes = 0, rawInputPixels = 0;
  let guaranteedUniqueBytes = 0, guaranteedUniquePixels = 0;
  let guaranteedRefCount = 0, guaranteedRefBytes = 0, guaranteedRefPixels = 0;
  let phase1BudgetExceeded = false;

  const validateImageHash = async (
    hash: string,
    meta: { guaranteedRefs: number; tentativeRefs: number; path: string; layerName: string },
    emitGlobal = true,
  ): Promise<Diagnostic[]> => {
    if (validatedHashes.has(hash)) return hashValidationErrors.get(hash) ?? [];
    validatedHashes.add(hash);
    if (phase1BudgetExceeded) {
      const err: Diagnostic = { code: 'export.asset-budget', path: meta.path, layerName: meta.layerName };
      hashValidationErrors.set(hash, [err]);
      return [err];
    }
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
      rawInputPixels += imagePixels;
      if (rawInputPixels > EXCHANGE_LIMITS.referencedImagePixels * 2) {
        phase1BudgetExceeded = true;
        throw new GateError('export.asset-budget');
      }
      let bytes = await source.getBytesAsync();
      checkpoint(signal);
      if (bytes.length > EXCHANGE_LIMITS.assetBytes) throw new GateError('export.asset-budget');
      rawInputBytes += bytes.length;
      if (rawInputBytes > EXCHANGE_LIMITS.referencedAssetBytes * 2) {
        phase1BudgetExceeded = true;
        throw new GateError('export.asset-budget');
      }
      const webp = bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70;
      const gif = bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70;
      const info = webp ? { ...inspectWebP(bytes, rasterLimits, meta.path), mime: 'image/webp' }
        : gif ? { ...inspectStaticGif(bytes, rasterLimits, meta.path), mime: 'image/gif', orientation: undefined }
          : inspectImage(bytes, rasterLimits, meta.path);
      if (!info || (info.mime !== 'image/png' && info.mime !== 'image/jpeg' && info.mime !== 'image/webp' && info.mime !== 'image/gif')) {
        throw new GateError('image.codec-unsupported');
      }
      const { mime } = info;
      const swap = (info.orientation ?? 1) >= 5;
      if ((swap ? info.height : info.width) !== size.width || (swap ? info.width : info.height) !== size.height) {
        throw new GateError('export.image-dimensions');
      }
      if (mime === 'image/png' || mime === 'image/jpeg') decodeRaster({ width: info.width, height: info.height, mime, id: hash, bytes }, true);
      let codec: 'png' | 'jpeg' = mime === 'image/jpeg' ? 'jpeg' : 'png';
      if (webp || gif || info.orientation) {
        if (!normalizeRaster) throw new GateError('image.decoder');
        const maximum = Math.min(EXCHANGE_LIMITS.assetBytes, EXCHANGE_LIMITS.totalAssetBytes);
        if (maximum < 1) throw new GateError('export.asset-budget');
        bytes = await normalizeRaster({ ...size, mime, bytes }, maximum);
        checkpoint(signal);
        if (bytes.length > maximum) throw new GateError('export.asset-budget');
        const normalized = inspectImage(bytes, rasterLimits, meta.path);
        if (!normalized || normalized.codec !== 'png' || normalized.width !== size.width || normalized.height !== size.height || normalized.orientation) {
          throw new GateError('image.transcode-result');
        }
        decodeRaster({ ...size, mime: 'image/png', id: hash, bytes });
        codec = 'png';
        normalizedImageWarnings.set(hash, {
          severity: 'warning', code: 'export.image-normalized', path: meta.path, layerName: meta.layerName, detail: info.mime + ' → PNG',
        });
      }
      const contentSha = sha256Hex(bytes);
      fetchedImages.set(hash, { bytes, contentSha, codec, width: size.width, height: size.height });
      if (meta.guaranteedRefs > 0) {
        if (!guaranteedUniqueShas.has(contentSha)) {
          guaranteedUniqueShas.add(contentSha);
          guaranteedUniqueBytes += bytes.length;
          guaranteedUniquePixels += imagePixels;
        }
        guaranteedRefCount += meta.guaranteedRefs;
        guaranteedRefBytes += bytes.length * meta.guaranteedRefs;
        guaranteedRefPixels += imagePixels * meta.guaranteedRefs;
        if (guaranteedUniqueShas.size > EXCHANGE_LIMITS.assets ||
            guaranteedUniqueBytes > EXCHANGE_LIMITS.totalAssetBytes ||
            guaranteedUniquePixels > EXCHANGE_LIMITS.totalImagePixels ||
            guaranteedRefCount > EXCHANGE_LIMITS.imageReferences ||
            guaranteedRefBytes > EXCHANGE_LIMITS.referencedAssetBytes ||
            guaranteedRefPixels > EXCHANGE_LIMITS.referencedImagePixels) {
          phase1BudgetExceeded = true;
          throw new GateError('export.asset-budget');
        }
      }
      return [];
    } catch (error) {
      checkpoint(signal);
      const d = asDiagnostic(error);
      const diag: Diagnostic = { ...d, path: d.path || meta.path, layerName: d.layerName ?? meta.layerName };
      hashValidationErrors.set(hash, [diag]);
      if (emitGlobal) record(diag, meta.path, meta.layerName, true);
      return [diag];
    }
  };

  // Compute exact guaranteed vs tentative image hash references over the surviving
  // Phase 0 documentList so discarded Phase 0 attempts and sibling paints inside
  // composite/container slots with pending Phase 2 image transforms cannot inflate
  // Phase 1 guaranteed output budgets.
  const phase1Hashes = new Map<string, { guaranteedRefs: number; tentativeRefs: number; path: string; layerName: string }>();
  const tentativeSlots = new Set<SlotTarget>();
  const collectTentativeSlots = (list: Node[]) => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      if (placeholderNodes.has(node)) continue;
      if (node.kind === 'group') {
        collectTentativeSlots(node.children);
        continue;
      }
      if (node.kind === 'text') continue;
      if (pendingImageMeta.has(node)) {
        const slot = slotTargets.get(node);
        if (slot && !slot.isRoot) tentativeSlots.add(slot);
      }
    }
  };
  const collectPhase1Hashes = (list: Node[], parentAt: string, inTentativeSubtree: boolean) => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      if (placeholderNodes.has(node)) continue;
      const at = parentAt + '/' + i;
      const slot = slotTargets.get(node);
      const nodeTentative = inTentativeSubtree || Boolean(slot && tentativeSlots.has(slot));
      if (node.kind === 'group') {
        collectPhase1Hashes(node.children, at + '/children', nodeTentative);
        continue;
      }
      if (node.kind === 'text' || !node.image) continue;
      const hash = node.image.id;
      const meta = hashMeta.get(hash);
      const entry = phase1Hashes.get(hash) ?? {
        guaranteedRefs: 0,
        tentativeRefs: 0,
        path: meta?.path ?? slot?.path ?? at,
        layerName: meta?.layerName ?? node.name,
      };
      if (nodeTentative || pendingImageMeta.has(node)) entry.tentativeRefs++;
      else entry.guaranteedRefs++;
      phase1Hashes.set(hash, entry);
    }
  };
  for (const doc of documentList) {
    for (const slide of doc.slides) collectTentativeSlots(slide.nodes);
  }
  documentList.forEach((doc, d) => doc.slides.forEach((slide, s) =>
    collectPhase1Hashes(slide.nodes, '/documents/' + d + '/slides/' + s + '/nodes', false)));

  let phase1Done = 0;
  const phase1Total = phase1Hashes.size;
  for (const [hash, meta] of phase1Hashes) {
    await validateImageHash(hash, meta, true);
    onProgress?.(++phase1Done, phase1Total);
    if (phase1BudgetExceeded) break;
  }

  // Abort early if document changed asynchronously during fonts.verify() or Phase 1
  if (mutatedByEvent || snapshotSelectionState(selection, series, name) !== initialSelectionDigest) {
    record(new GateError('export.stale-state', '/frames', 'document changed during export'), '/frames', undefined, true, -1);
    requireCompatible();
  }

  // Phase 2: Resolve pending image transforms (CROP, rotated FILL/FIT, mask, inset vector box)
  const resolveImageTransforms = (list: Node[], parentAt: string) => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      const at = parentAt + '/' + i;
      if (placeholderNodes.has(node)) continue;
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
        const owner = slot && !slot.isRoot ? slot : undefined;
        const errPath = owner ? owner.path + '/image/transform' : at + '/image/transform';
        const err: Diagnostic = { code: 'export.crop', path: errPath, detail: 'skew, aspect ratio or zoom', layerName: node.name };
        const canIsolate = owner && canIsolateForRaster(owner.scene, false, [err]);
        if (owner && canIsolate) {
          owner.failed = true;
          plannedFallbacks.push({
            frameIndex: owner.frameIndex,
            rootFrame: owner.rootFrame,
            scene: owner.scene,
            toCanvas: owner.toCanvas,
            path: owner.path,
            depth: owner.depth,
            inheritedOpacity: owner.inheritedOpacity,
            parentList: owner.parentList,
            slotIndex: owner.slotIndex,
            visitOrder: owner.visitOrder,
            diagOrder: diagSeq++,
            errors: [err],
            phase: 2,
          });
        } else {
          record(err, err.path, node.name, true);
        }
      }
    }
  };
  documentList.forEach((doc, d) => doc.slides.forEach((slide, s) =>
    resolveImageTransforms(slide.nodes, '/documents/' + d + '/slides/' + s + '/nodes')));

  // Phase 2.5: Normalize fallback plan per occurrence, run unified safety & limit audit, pre-estimate resources, and verify consent
  const mergedByOccurrence = new Map<string, PlannedFallback>();
  for (const entry of plannedFallbacks) {
    const occKey = entry.frameIndex + '\0' + entry.scene.id;
    const existing = mergedByOccurrence.get(occKey);
    if (!existing) {
      mergedByOccurrence.set(occKey, { ...entry, errors: [...entry.errors] });
    } else {
      for (const err of entry.errors) {
        if (!existing.errors.some(e => e.code === err.code && e.path === err.path)) {
          existing.errors.push(err);
        }
      }
      if (entry.visitOrder < existing.visitOrder) {
        existing.visitOrder = entry.visitOrder;
        existing.diagOrder = Math.min(existing.diagOrder, entry.diagOrder);
      }
      if (entry.phase === 2 && existing.phase !== 0) {
        existing.phase = 2;
        existing.parentList = entry.parentList;
        existing.slotIndex = entry.slotIndex;
      }
    }
  }
  const scenesByFrame = new Map<number, Set<SceneNode>>();
  for (const fb of mergedByOccurrence.values()) {
    let set = scenesByFrame.get(fb.frameIndex);
    if (!set) { set = new Set(); scenesByFrame.set(fb.frameIndex, set); }
    set.add(fb.scene);
  }
  const survivingPlan = [...mergedByOccurrence.values()]
    .filter(fb => {
      const set = scenesByFrame.get(fb.frameIndex)!;
      let cursor: BaseNode | null = fb.scene.parent;
      for (let steps = 0; cursor && steps < 1024; steps++) {
        if (cursor === fb.rootFrame) break;
        if (set.has(cursor as SceneNode)) return false;
        cursor = cursor.parent;
      }
      return true;
    })
    .sort((a, b) => a.visitOrder - b.visitOrder);

  const normalizedFallbacks: PlannedFallback[] = [];
  let phase25Done = 0;
  const phase25Total = survivingPlan.length;
  for (const fb of survivingPlan) {
    checkpoint(signal);
    if (!canIsolateForRaster(fb.scene, false, fb.errors)) {
      for (const err of fb.errors) record(err, err.path || fb.path, err.layerName ?? fb.scene.name, true, fb.diagOrder);
      onProgress?.(++phase25Done, phase25Total);
      continue;
    }
    const frameAudit = frameAuditSets[fb.frameIndex];
    const auditState = {
      countedSceneNodes: frameAudit.countedSceneNodes,
      countedTextNodes: frameAudit.countedTextNodes,
      countedImagePaintKeys: frameAudit.countedImagePaintKeys,
      getCount: () => count,
      addCount: (n: number) => { count += n; },
      getTextUnits: () => textUnits,
      addTextUnits: (n: number) => { textUnits += n; },
      getRuns: () => runs,
      addRuns: (n: number) => { runs += n; },
      getImageRefs: () => imageReferences,
      addImageRefs: (n: number) => { imageReferences += n; },
      ensureHashValidated: async (imageHash: string, paintAt: string, layerName: string) => {
        const res = await validateImageHash(imageHash, { guaranteedRefs: 0, tentativeRefs: 0, path: paintAt, layerName }, false);
        onProgress?.(phase25Done, phase25Total);
        return res;
      },
    };
    const auditIssues = await auditSubtreeForIsolation(fb.scene, api, fb.path, fb.depth, auditState);
    onProgress?.(++phase25Done, phase25Total);
    if (auditIssues.length) {
      for (const err of auditIssues) record(err, err.path || fb.path, err.layerName ?? fb.scene.name, true, fb.diagOrder);
      continue;
    }
    if (fb.phase === 2) {
      const placeholder = createPlaceholderNode(fb.scene, fb.inheritedOpacity);
      fb.parentList[fb.slotIndex] = placeholder;
      // Prune stale Phase 0 warnings belonging to the replaced native subtree
      const prefix = fb.path + '/';
      for (let di = diagnostics.length - 1; di >= 0; di--) {
        if (diagnostics[di].path === fb.path || diagnostics[di].path.startsWith(prefix)) {
          diagnostics.splice(di, 1);
        }
      }
    }
    const bounds = validRenderBounds(fb.scene);
    if (!bounds) {
      record(new GateError('export.asset-budget', fb.path, 'invalid render bounds'), fb.path, fb.scene.name, true, fb.diagOrder);
      continue;
    }
    const unclipped = clippedUnboundedBox(fb.scene, bounds);
    fb.minW = Math.max(1, Math.floor(bounds.width));
    fb.minH = Math.max(1, Math.floor(bounds.height));
    fb.maxW = Math.max(
      fb.minW,
      Math.ceil(bounds.x + bounds.width) - Math.floor(bounds.x),
      unclipped ? Math.ceil(unclipped.x + unclipped.width) - Math.floor(unclipped.x) : 0,
    );
    fb.maxH = Math.max(
      fb.minH,
      Math.ceil(bounds.y + bounds.height) - Math.floor(bounds.y),
      unclipped ? Math.ceil(unclipped.y + unclipped.height) - Math.floor(unclipped.y) : 0,
    );
    fb.minPx = fb.minW * fb.minH;
    fb.losesTextEditability = containsVisibleText(fb.scene);
    fb.subtreeDigest = snapshotSceneSubtree(fb.scene, fb.inheritedOpacity, fb.toCanvas);
    normalizedFallbacks.push(fb);
    if (!collectPlaceholders) {
      const first = fb.errors[0];
      fallbackCandidates.push({
        nodeId: fb.scene.id,
        path: first.path || fb.path,
        layerName: fb.scene.name,
        layerType: fb.scene.type,
        code: first.code,
        ...(first.detail && { detail: first.detail }),
        losesTextEditability: fb.losesTextEditability,
        subtreeDigest: fb.subtreeDigest,
      });
      for (const err of fb.errors) {
        record(err, err.path || fb.path, err.layerName ?? fb.scene.name, false, fb.diagOrder);
      }
    }
  }

  // Re-verify document did not mutate during async Phase 2.5 validation
  if (mutatedByEvent || snapshotSelectionState(selection, series, name) !== initialSelectionDigest) {
    record(new GateError('export.stale-state', '/frames', 'document changed during export'), '/frames', undefined, true, -1);
    requireCompatible();
  }

  // Enforce fallback candidate count budget
  if (normalizedFallbacks.length > EXCHANGE_LIMITS.assets) {
    record(new GateError('export.fallback-budget', '/frames', `${normalizedFallbacks.length} > ${EXCHANGE_LIMITS.assets}`), '/frames', undefined, true, -1);
  }

  // Exact post-Phase-2 surviving native metrics & conservative lower-bound pre-estimation
  let projectedNodes = 0;
  let projectedTextUnits = 0;
  let projectedRuns = 0;
  let projectedVectorCommands = 0;
  let projectedEffects = 0;
  const nativeUniqueShas = new Set<string>();
  const nativePngDims: { w: number; h: number }[] = [];
  let nativeUniqueBytes = 0, nativeUniquePixels = 0, nativeRefCount = 0, nativeRefBytes = 0, nativeRefPixels = 0;
  let nativeEmbeddedBytes = 0, nativeMaxRaster = 0;

  const inspectProjectedNodes = (list: Node[], parentAt: string, mirrorFactor: number) => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      const at = parentAt + '/' + i;
      projectedNodes++;
      if (placeholderNodes.has(node)) continue;
      if (node.kind === 'group') {
        inspectProjectedNodes(node.children, at + '/children', mirrorFactor);
        continue;
      }
      if (node.kind === 'text') {
        projectedTextUnits += node.text.value.length;
        projectedRuns += node.text.runs.length + (node.text.paragraphs?.length ?? 0);
        continue;
      }
      if (node.kind === 'vector' && node.vector) {
        try {
          projectedVectorCommands += parseVectorPath(node.vector.data, at + '/vector/data', undefined, true).length;
        } catch { /* validated during encode */ }
      }
      projectedEffects += node.effects ? node.effects.length : node.effect ? 1 : 0;
      if (node.image) {
        const src = fetchedImages.get(node.image.id);
        if (!src) continue;
        const px = src.width * src.height;
        const mimeLen = src.codec === 'jpeg' ? 10 : 9; // 'image/jpeg' vs 'image/png'
        nativeRefCount++;
        nativeRefBytes += src.bytes.length;
        nativeRefPixels += px;
        nativeEmbeddedBytes += (mimeLen + 13 + 4 * Math.ceil(src.bytes.length / 3)) * mirrorFactor;
        if (!nativeUniqueShas.has(src.contentSha)) {
          nativeUniqueShas.add(src.contentSha);
          nativeUniqueBytes += src.bytes.length;
          nativeUniquePixels += px;
          nativeMaxRaster = Math.max(nativeMaxRaster, px * 8);
          if (src.codec === 'png') nativePngDims.push({ w: src.width, h: src.height });
        }
      }
    }
  };
  documentList.forEach((doc, d) => {
    const mirrorsFirst = doc.kind === 'card' || doc.slides.length > 1;
    doc.slides.forEach((slide, s) =>
      inspectProjectedNodes(slide.nodes, '/documents/' + d + '/slides/' + s + '/nodes', mirrorsFirst && s === 0 ? 2 : 1));
  });

  if (projectedNodes > LIMITS.nodes) {
    record(new GateError('export.node-budget', '/frames'), '/frames', undefined, true, -1);
  }
  if (Math.max(projectedTextUnits, textUnits) > EXCHANGE_LIMITS.textUnits || Math.max(projectedRuns, runs) > EXCHANGE_LIMITS.runs) {
    record(new GateError('export.text-size', '/frames'), '/frames', undefined, true, -1);
  }
  if (projectedVectorCommands > VECTOR_LIMITS.totalCommands) {
    record(new GateError('export.vector', '/frames', 'document vector budget'), '/frames', undefined, true, -1);
  }
  if (projectedEffects > 32) {
    record(new GateError('export.effect-stack', '/frames', 'document effect budget'), '/frames', undefined, true, -1);
  }
  if (nativeUniqueShas.size > EXCHANGE_LIMITS.assets ||
      nativeUniqueBytes > EXCHANGE_LIMITS.totalAssetBytes ||
      nativeUniquePixels > EXCHANGE_LIMITS.totalImagePixels ||
      nativeRefCount > EXCHANGE_LIMITS.imageReferences ||
      nativeRefBytes > EXCHANGE_LIMITS.referencedAssetBytes ||
      nativeRefPixels > EXCHANGE_LIMITS.referencedImagePixels) {
    record(new GateError('export.asset-budget', '/frames', 'surviving native asset budget exceeded'), '/frames', undefined, true, -1);
  }

  if (normalizedFallbacks.length > 0 && !hasHardBlockers) {
    const totalMinRefPx = normalizedFallbacks.reduce((sum, fb) => sum + (fb.minPx ?? 0), 0);
    if (nativeRefCount + normalizedFallbacks.length > EXCHANGE_LIMITS.imageReferences ||
        nativeRefPixels + totalMinRefPx > EXCHANGE_LIMITS.referencedImagePixels) {
      record(new GateError('export.asset-budget', '/frames', 'referenced raster budget exceeded'), '/frames', undefined, true, -1);
    } else {
      const uniqueFallbackScenes = new Map<SceneNode, PlannedFallback>();
      for (const fb of normalizedFallbacks) {
        if (!uniqueFallbackScenes.has(fb.scene)) uniqueFallbackScenes.set(fb.scene, fb);
      }
      const buckets: { minW: number; maxW: number; minH: number; maxH: number; minPx: number }[] = [];
      for (const fb of uniqueFallbackScenes.values()) {
        const minW = fb.minW!, maxW = fb.maxW!, minH = fb.minH!, maxH = fb.maxH!, minPx = fb.minPx!;
        if (nativePngDims.some(d => d.w >= minW && d.w <= maxW && d.h >= minH && d.h <= maxH)) continue;
        const overlap = buckets.find(b => b.maxW >= minW && b.minW <= maxW && b.maxH >= minH && b.minH <= maxH);
        if (overlap) {
          overlap.minW = Math.min(overlap.minW, minW);
          overlap.maxW = Math.max(overlap.maxW, maxW);
          overlap.minH = Math.min(overlap.minH, minH);
          overlap.maxH = Math.max(overlap.maxH, maxH);
          overlap.minPx = Math.min(overlap.minPx, minPx);
        } else {
          buckets.push({ minW, maxW, minH, maxH, minPx });
        }
      }
      const lowerUniqueAssets = nativeUniqueShas.size + buckets.length;
      const lowerUniquePixels = nativeUniquePixels + buckets.reduce((sum, b) => sum + b.minPx, 0);
      const lowerStoredBytes = projectedNodes * 720 + projectedRuns * 360 + nativeEmbeddedBytes;
      const lowerMaxRaster = Math.max(nativeMaxRaster, ...buckets.map(b => b.minPx * 8));
      const lowerWorkingBytes = nativeUniqueBytes + lowerUniquePixels * 4 + lowerMaxRaster + 4 * lowerStoredBytes;
      if (lowerUniqueAssets > EXCHANGE_LIMITS.assets ||
          lowerUniquePixels > EXCHANGE_LIMITS.totalImagePixels ||
          lowerStoredBytes > 28 * 1024 ** 2 ||
          lowerWorkingBytes > 192 * 1024 ** 2) {
        record(new GateError('export.asset-budget', '/frames', 'estimated raster budget exceeded'), '/frames', undefined, true, -1);
      }
    }
  }

  // Exact consent fingerprint verification BEFORE any exportAsync
  flushBlockers();
  if (typeof rasterFallback === 'object' && !hasHardBlockers && !blockers.length && normalizedFallbacks.length) {
    const currentCandidates: RasterFallbackCandidate[] = normalizedFallbacks.map(ph => ({
      nodeId: ph.scene.id,
      path: ph.errors[0].path || ph.path,
      layerName: ph.scene.name,
      layerType: ph.scene.type,
      code: ph.errors[0].code,
      ...(ph.errors[0].detail && { detail: ph.errors[0].detail }),
      losesTextEditability: Boolean(ph.losesTextEditability),
      subtreeDigest: ph.subtreeDigest,
    }));
    const currentToken = fallbackConsentFingerprint(currentCandidates, initialSelectionDigest);
    if (currentToken !== rasterFallback.approvedFingerprint) {
      const staleDiagnostics: Diagnostic[] = currentCandidates.map(c => ({
        code: c.code, path: c.path, detail: c.detail, layerName: c.layerName,
      }));
      throw new ExportBlocked(staleDiagnostics, currentCandidates, false, currentToken);
    }
  }

  requireCompatible();

  // Phase 3 & 4: Finalize surviving native assets + incrementally rasterize & add fallback PNGs into a single encoder
  const encoder = createExchangeEncoder({ limits: LIMITS, hashStats });
  const capabilities = new Set<string>();
  const addedAssets = new Map<string, { id: string; width: number; height: number }>();
  const seenPngDims = new Set<string>();
  let uniqueAssets = 0, pixels = 0, outputBytes = 0, outputReferenced = 0, referencedPixels = 0;
  let assetBudgetFailed = false;

  const mapLimitError = (error: unknown, fallbackPath: string): Diagnostic => {
    if (error instanceof ExchangeError && error.diagnostic.code === 'limit.exceeded') {
      const detail = error.diagnostic.detail;
      const code = ['assets', 'assetBytes', 'totalAssetBytes', 'imageDimension', 'imagePixels', 'totalImagePixels',
        'imageReferences', 'referencedAssetBytes', 'referencedImagePixels', 'archiveBytes', 'payloadBytes',
        'editorStoredBytes', 'editorWorkingBytes'].includes(detail ?? '')
        ? 'export.asset-budget'
        : ['textUnitsPerLayer', 'textUnits', 'runsPerLayer', 'runs'].includes(detail ?? '')
          ? 'export.text-size'
          : ['vectorCommands', 'totalCommands', 'commands', 'contours'].includes(detail ?? '')
            ? 'export.vector'
            : detail === 'effects'
              ? 'export.effect-stack'
              : detail === 'fontFaces'
                ? 'export.font-descriptor'
                : 'export.node-budget';
      const layerName = (error.diagnostic as { layerName?: string }).layerName;
      return { code, path: error.diagnostic.path || fallbackPath, ...(detail !== undefined && { detail }), ...(layerName && { layerName }) };
    }
    return asDiagnostic(error);
  };

  const addEncoderAsset = (bytes: Uint8Array, at: string) => {
    try {
      return encoder.addAsset(bytes, at);
    } catch (error) {
      const d = asDiagnostic(error);
      if (d.code === 'limit.exceeded') throw new GateError('export.asset-budget', at, d.detail);
      throw error;
    }
  };

  const finalizeNodeList = (list: Node[], parentAt: string) => {
    for (let i = 0; i < list.length; i++) {
      if (assetBudgetFailed) return;
      const node = list[i];
      if (placeholderNodes.has(node)) continue;
      const at = parentAt + '/' + i;
      if (node.kind === 'group') {
        finalizeNodeList(node.children, at + '/children');
        continue;
      }
      if (node.kind === 'text' || !node.image) continue;
      const key = node.image.id;
      let info = addedAssets.get(key);
      const source = fetchedImages.get(key);
      if (!source) continue;
      const imagePixels = source.width * source.height;
      referencedPixels += imagePixels;
      outputReferenced += source.bytes.length;
      if (referencedPixels > EXCHANGE_LIMITS.referencedImagePixels || outputReferenced > EXCHANGE_LIMITS.referencedAssetBytes) {
        assetBudgetFailed = true;
        record(new GateError('export.asset-budget'), at, node.name);
        return;
      }
      if (!info) {
        try {
          const { id, codec, width, height, added } = addEncoderAsset(source.bytes, at);
          if (added) {
            uniqueAssets++;
            outputBytes += source.bytes.length;
            pixels += imagePixels;
            if (codec === 'png') seenPngDims.add(width + 'x' + height);
          }
          if (outputBytes > EXCHANGE_LIMITS.totalAssetBytes || pixels > EXCHANGE_LIMITS.totalImagePixels) {
            assetBudgetFailed = true;
            record(new GateError('export.asset-budget'), at, node.name);
            return;
          }
          const normWarn = normalizedImageWarnings.get(key);
          if (normWarn) diagnostics.push(normWarn);
          capabilities.add('raster.' + codec);
          info = { id, width, height };
          addedAssets.set(key, info);
        } catch (error) {
          assetBudgetFailed = true;
          record(error, at, node.name);
          return;
        }
      }
      list[i] = { ...node, image: { ...node.image, id: info.id } };
    }
  };
  documentList.forEach((doc, d) => doc.slides.forEach((slide, s) =>
    finalizeNodeList(slide.nodes, '/documents/' + d + '/slides/' + s + '/nodes')));
  requireCompatible();

  if (collectPlaceholders && normalizedFallbacks.length) {
    const rasterizedByScene = new Map<SceneNode, { bytes: Uint8Array; width: number; height: number; assetId: string; codec: string }>();
    let remainingMinRefPixels = normalizedFallbacks.reduce((sum, fb) => sum + (fb.minPx ?? 0), 0);
    const uniqueFallbackSceneCount = new Set(normalizedFallbacks.map(fb => fb.scene)).size;
    let uniqueExportAsyncCount = 0;
    const hasMatchingDim = (minW: number, maxW: number, minH: number, maxH: number) => {
      for (const dim of seenPngDims) {
        const [dw, dh] = dim.split('x').map(Number);
        if (dw >= minW && dw <= maxW && dh >= minH && dh <= maxH) return true;
      }
      return false;
    };
    for (const ph of normalizedFallbacks) {
      await tick();
      checkpoint(signal);
      try {
        if (mutatedByEvent || ph.scene.removed || !ph.scene.visible ||
            snapshotSceneSubtree(ph.scene, ph.inheritedOpacity, ph.toCanvas) !== ph.subtreeDigest) {
          throw new GateError('export.stale-state', ph.path, 'layer changed during export');
        }
        const bounds = validRenderBounds(ph.scene);
        if (!bounds) throw new GateError('export.asset-budget', ph.path, 'invalid render bounds');
        const unclipped = clippedUnboundedBox(ph.scene, bounds);
        let raster = rasterizedByScene.get(ph.scene);
        if (!raster) {
          const minW = Math.max(1, Math.floor(bounds.width));
          const maxW = Math.max(
            minW,
            Math.ceil(bounds.x + bounds.width) - Math.floor(bounds.x),
            unclipped ? Math.ceil(unclipped.x + unclipped.width) - Math.floor(unclipped.x) : 0,
          );
          const minH = Math.max(1, Math.floor(bounds.height));
          const maxH = Math.max(
            minH,
            Math.ceil(bounds.y + bounds.height) - Math.floor(bounds.y),
            unclipped ? Math.ceil(unclipped.y + unclipped.height) - Math.floor(unclipped.y) : 0,
          );
          const minPx = minW * minH;
          // Stop before calling exportAsync if this candidate cannot possibly fit even before decoding
          if ((uniqueAssets + 1 > EXCHANGE_LIMITS.assets || pixels + minPx > EXCHANGE_LIMITS.totalImagePixels) &&
              !hasMatchingDim(minW, maxW, minH, maxH)) {
            throw new GateError('export.asset-budget', ph.path);
          }
          const bytes = await ph.scene.exportAsync({ format: 'PNG', contentsOnly: true, constraint: { type: 'SCALE', value: 1 } });
          checkpoint(signal);
          uniqueExportAsyncCount++;
          if (mutatedByEvent ||
              snapshotSceneSubtree(ph.scene, ph.inheritedOpacity, ph.toCanvas) !== ph.subtreeDigest ||
              ((projectedNodes <= 256 || uniqueExportAsyncCount % 8 === 0) &&
                snapshotSelectionState(selection, series, name) !== initialSelectionDigest)) {
            throw new GateError('export.stale-state', ph.path, 'document changed during export');
          }
          if (bytes.length > EXCHANGE_LIMITS.assetBytes) throw new GateError('export.asset-budget', ph.path);
          const info = inspectImage(bytes, rasterLimits, ph.path);
          if (!info || info.codec !== 'png' || info.orientation) throw new GateError('image.transcode-result', ph.path);
          decodeRaster({ width: info.width, height: info.height, mime: 'image/png', id: ph.scene.id, bytes }, true);
          const { id, codec, width, height, added } = addEncoderAsset(bytes, ph.path);
          if (added) {
            uniqueAssets++;
            outputBytes += bytes.length;
            pixels += width * height;
            seenPngDims.add(width + 'x' + height);
          }
          if (uniqueAssets > EXCHANGE_LIMITS.assets ||
              outputBytes > EXCHANGE_LIMITS.totalAssetBytes ||
              pixels > EXCHANGE_LIMITS.totalImagePixels) {
            throw new GateError('export.asset-budget', ph.path);
          }
          capabilities.add('raster.' + codec);
          raster = { bytes, width, height, assetId: id, codec };
          rasterizedByScene.set(ph.scene, raster);
          onProgress?.(uniqueExportAsyncCount, uniqueFallbackSceneCount);
        }
        const imagePixels = raster.width * raster.height;
        referencedPixels += imagePixels;
        outputReferenced += raster.bytes.length;
        remainingMinRefPixels -= ph.minPx ?? 0;
        if (referencedPixels > EXCHANGE_LIMITS.referencedImagePixels ||
            referencedPixels + remainingMinRefPixels > EXCHANGE_LIMITS.referencedImagePixels ||
            outputReferenced > EXCHANGE_LIMITS.referencedAssetBytes) {
          throw new GateError('export.asset-budget', ph.path);
        }
        const gridX = Math.floor(bounds.x);
        const gridY = Math.floor(bounds.y);
        const gridW = Math.ceil(bounds.x + bounds.width) - gridX;
        const gridH = Math.ceil(bounds.y + bounds.height) - gridY;
        let placeX = bounds.x, placeY = bounds.y, placeW = bounds.width, placeH = bounds.height;
        if (unclipped &&
            Math.abs(raster.width - unclipped.width) <= 2 && Math.abs(raster.height - unclipped.height) <= 2) {
          placeX = unclipped.x;
          placeY = unclipped.y;
          placeW = unclipped.width;
          placeH = unclipped.height;
        } else if (raster.width === gridW && raster.height === gridH) {
          placeX = gridX;
          placeY = gridY;
          placeW = gridW;
          placeH = gridH;
        }
        const transform = normalizeRigid(multiply(ph.toCanvas, [[1, 0, placeX], [0, 1, placeY]]), placeW, placeH);
        if (!transform) throw new GateError('export.affine', ph.path);
        const replacement: Shape = {
          id: ph.scene.id,
          name: packetName(ph.scene.name),
          kind: 'rect',
          visible: true,
          locked: ph.scene.locked,
          opacity: ph.inheritedOpacity,
          w: placeW,
          h: placeH,
          transform,
          image: { id: raster.assetId, mode: 'FILL' },
        };
        ph.parentList[ph.slotIndex] = replacement;
        const first = ph.errors[0];
        const rawDetail = [first.code, first.detail, ph.losesTextEditability ? 'text-rasterized' : undefined].filter(Boolean).join(' · ');
        const detail = Array.from(rawDetail).slice(0, 500).join('');
        diagnostics.push({
          severity: 'warning',
          code: 'export.raster-fallback',
          path: first.path || ph.path,
          layerName: ph.scene.name,
          detail,
        });
      } catch (error) {
        checkpoint(signal);
        record(error, ph.path, ph.scene.name, true);
        break;
      }
    }
    requireCompatible();
    await tick();
    checkpoint(signal);
    if (mutatedByEvent || snapshotSelectionState(selection, series, name) !== initialSelectionDigest) {
      record(new GateError('export.stale-state', '/frames', 'document changed during export'), '/frames', undefined, true, -1);
      requireCompatible();
    }
  }
  requireCompatible();

  // Structural invariant: no unresolved fallback placeholder may ever reach the encoder
  const assertNoUnresolvedPlaceholders = (list: Node[], parentAt: string) => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      const at = parentAt + '/' + i;
      if (placeholderNodes.has(node)) {
        record(new GateError('export.internal-placeholder', at, node.name), at, node.name, true, -1);
        continue;
      }
      if (node.kind === 'group') assertNoUnresolvedPlaceholders(node.children, at + '/children');
    }
  };
  documentList.forEach((doc, d) => doc.slides.forEach((slide, s) =>
    assertNoUnresolvedPlaceholders(slide.nodes, '/documents/' + d + '/slides/' + s + '/nodes')));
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
  let encoded: ReturnType<typeof encoder.encode>;
  let readbackStarted: number;
  try {
    encoded = encoder.encode({
      format: EXCHANGE_FORMAT, ...typographyEnvelope(documentList, [...capabilities]), createdAt: new Date().toISOString(),
      producer: { id: 'figma', version: 'f2.1' },
      diagnostics: diagnostics.map(({ severity, code, path, detail }) => ({ severity, code, path, ...(detail && { detail }) })),
      documents: documentList,
    });
    readbackStarted = Date.now();
    const readback = decodeExchange(encoded.bytes, { limits: LIMITS, hashStats });
    projectKartochnayaImport(readback, encoded.bytes.length, (error: unknown) => record(mapLimitError(error, ''), ''));
  } catch (error) {
    record(mapLimitError(error, ''), '');
    requireCompatible();
    throw error;
  }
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
  } finally {
    if (pageSubscribed) {
      try { watchedPage?.off?.('nodechange', onMutation); } catch { /* ignore */ }
    }
    if (styleSubscribed) {
      try { apiEvents.off?.('stylechange', onMutation); } catch { /* ignore */ }
    }
  }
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
