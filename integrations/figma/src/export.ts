import { exchangeDownloadName } from '../../../src/core/download-name.mjs';
import { markerHint } from './marked-line.ts';
import { recoveryWriter } from '../../../src/exchange/recovery.mjs';
import { recoverNative } from './recovery.ts';
import { readEffects, supportsEffects } from './effects.ts';
import { projectKartochnayaImport } from '../../../src/exchange/adapters/kartochnaya-projection.mjs';
import { cropFields } from '../../../src/exchange/image-crop.mjs';
import { readStroke } from './stroke.ts';
import { colorHex, gradientInBox, isGradientPaint, readGradient } from './gradient.ts';
import { readEditableVector, readParametricVector, samePaints } from './vector.ts';
import { EXCHANGE_FORMAT, EXCHANGE_LIMITS, createExchangeEncoder, decodeExchange, typographyEnvelope } from '../../../src/exchange/index.mjs';
import { VECTOR_LIMITS } from '../../../src/exchange/vector-path.mjs';
import type { NormalizeRaster } from './raster-transport.ts';
import { inspectStaticGif } from '../../../src/exchange/gif.mjs';
import { inspectWebP } from '../../../src/exchange/webp.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { asDiagnostic, checkpoint, GateError, inverse, multiply, rigid, SERIES_FRAME, TEMPLATE_FRAME, type AbortSignal, type Diagnostic, type Document, type ImageRef, type Node, type Shape, type Solid, type Text, type TextStyle } from './model.ts';
import { exportFontChecks } from './fonts.ts';
import { CLIP_TEXT_BOX, clipChild } from './text-box.ts';
import { readLists } from './lists.ts';
import { decodeRaster } from './raster.ts';
import type { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { LIMITS, PNG_BYTES } from './protocol.ts';
import { tick } from './preflight.ts';
import { readQuadraticRectangle } from './quadratic-rectangle.ts';

const reject = (path: string, detail?: string): never => { throw new GateError('export.unsupported', path, detail); };

export class ExportBlocked extends GateError {
  constructor(readonly diagnostics: Diagnostic[]) {
    const { code, path, detail, layerName } = diagnostics[0];
    super(code, path, detail, layerName);
  }
}

const rasterLimits = { ...EXCHANGE_LIMITS, ...LIMITS };

function onePaint(paints: readonly Paint[] | PluginAPI['mixed'], path: string): Paint | undefined {
  if (typeof paints === 'symbol') return reject(path, 'mixed paints');
  const visible = paints.filter(paint => paint.visible !== false);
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

const TEXT_FIELDS = [
  'fontName', 'fontSize', 'fills', 'lineHeight', 'letterSpacing', 'textDecoration', 'textCase',
  'textDecorationStyle', 'hyperlink', 'openTypeFeatures',
  'textDecorationThickness', 'textDecorationOffset', 'textDecorationColor', 'textDecorationSkipInk',
] as const;

type ExportFont = ReturnType<typeof exportFontChecks>['read'];
type ExportWarning = Diagnostic & { severity: 'warning' };
type ReportBlocker = (error: GateError, path: string, layerName?: string) => void;

function readText(api: PluginAPI, node: TextNode, path: string, readFont: ExportFont,
  warnings: ExportWarning[], record: ReportBlocker, gradient?: GradientPaint): Text {
  const checks: [string, unknown, unknown][] = [
    ['textTruncation', node.textTruncation, 'DISABLED'],
    ['paragraphSpacing', node.paragraphSpacing, 0], ['paragraphIndent', node.paragraphIndent, 0],
    ['strokes', node.strokes.length, 0],
    ['hangingPunctuation', Boolean(node.hangingPunctuation), false], ['hangingList', Boolean(node.hangingList), false],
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

  const style = (data: Style, at: string): TextStyle => {
    const { fontName, fontSize, lineHeight, letterSpacing, textDecoration, textCase } = data;
    const font = readFont(fontName, at + '/font', node.name);
    if (textCase !== 'ORIGINAL' && textCase !== 'UPPER' && textCase !== 'LOWER') return reject(at + '/textCase', 'textCase = ' + textCase);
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
    const detail = (field: string, value: unknown) =>
      field + ' = ' + (JSON.stringify(value) ?? 'undefined').slice(0, 180) + ' · UTF-16 [' + start + ', ' + end + ')';
    const check = (field: keyof typeof segment, unsupported: boolean) => {
      if (unsupported) record(new GateError('export.unsupported', at + '/' + field, detail(field, segment[field])), at, node.name);
    };
    check('hyperlink', Boolean(segment.hyperlink));
    check('openTypeFeatures', Object.keys(segment.openTypeFeatures ?? {}).length > 0);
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
    return { start, end, ...style(segment, at) };
  });
  const first = segments[0];
  const base = first ? style(first, path + '/base') :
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
  const value = node.characters;
  const paragraphs = readLists(api, node, path);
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

const packetName = (name:string) => Array.from(name).slice(0,200).join('');

function checkAppearance(node: SceneNode, path: string, record: ReportBlocker, effectsSupported = false) {
  if ('isMask' in node && node.isMask) record(new GateError('export.mask', path + '/isMask'), path, node.name);
  if ('blendMode' in node && node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') {
    record(new GateError('export.blend', path + '/blendMode', node.blendMode), path, node.name);
  }
  if (!effectsSupported && 'effects' in node && node.effects.some(effect => effect.visible !== false)) {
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
    // Overflow is advisory. Export itself verifies the structural budgets.
    if (--remaining < 0 || depth > EXCHANGE_LIMITS.groupDepth || !node.visible) return false;
    const [[a,b,x],[c,d,y]] = multiply(local,node.absoluteTransform);
    const stroke = 'strokeWeight' in node && typeof node.strokeWeight === 'number' && node.strokes.length
      ? node.strokeWeight * (node.strokeAlign === 'OUTSIDE' ? 1 : node.strokeAlign === 'CENTER' ? .5 : 0) : 0;
    const beyond = [-stroke, node.width + stroke].some(u => [-stroke, node.height + stroke].some(v =>
      a*u+b*v+x < -.01 || a*u+b*v+x > frame.width+.01 || c*u+d*v+y < -.01 || c*u+d*v+y > frame.height+.01));
    if (beyond) return true;
    if (node.type === 'GROUP' || isContainer(node) && !node.clipsContent)
      return node.children.some(child => outside(child, depth + 1));
    return false;
  }
  return frame.children.some(node => outside(node, 0));
}

export async function exportPackage(api: PluginAPI, selection: readonly SceneNode[], signal: AbortSignal, hashStats?: Sha256Stats,
  { series = false, name, normalizeRaster }: { series?: boolean; name?: string; normalizeRaster?: NormalizeRaster } = {}) {
  const started = Date.now();
  if (!selection.length || selection.length > (series ? EXCHANGE_LIMITS.slides : EXCHANGE_LIMITS.documents)) {
    throw new GateError('export.selection');
  }
  if (series && selection.some(frame => frame.getPluginData(TEMPLATE_FRAME) === '1')) {
    throw new GateError('export.series-template');
  }
  const fonts = exportFontChecks(api);
  const hashes = new Map<string, { references: number; path: string; layerName: string }>();
  const diagnostics: ExportWarning[] = [];
  const blockers: Diagnostic[] = [];
  let omittedBlockers = 0;
  const record = (error: unknown, path: string, layerName?: string) => {
    const diagnostic = asDiagnostic(error);
    if (blockers.length < LIMITS.diagnostics - 1) {
      blockers.push({ ...diagnostic, path: diagnostic.path || path, layerName: diagnostic.layerName ?? layerName });
    } else omittedBlockers++;
  };
  const requireCompatible = () => {
    if (omittedBlockers) blockers.push({ code: 'export.more-errors', path: '', detail: String(omittedBlockers) });
    if (blockers.length) throw new ExportBlocked(blockers);
  };
  const attempt = <T>(read: () => T, path: string, layerName: string) => {
    try { return read(); }
    catch (error) {
      if (!(error instanceof GateError) || ['export.node-budget', 'export.asset-budget', 'export.text-size'].includes(error.code)) throw error;
      record(error, path, layerName);
    }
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
      if (scene.opacity !== 1) record(new GateError('export.group-opacity', at + '/opacity', String(scene.opacity)), at, scene.name);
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
    const readImage = (main: ImagePaint, at: string, layerName: string): ImageRef => {
      if (!main.imageHash || main.scaleMode === 'TILE' || main.rotation ||
          Object.values(main.filters ?? {}).some(value => value !== 0)) return reject(at, 'image paint parameters');
      const entry = hashes.get(main.imageHash) ?? { references: 0, path: at, layerName };
      entry.references++;
      hashes.set(main.imageHash, entry);
      if (hashes.size > EXCHANGE_LIMITS.assets || ++imageReferences > EXCHANGE_LIMITS.imageReferences)
        throw new GateError('export.asset-budget', at);
      let transform;
      if (main.scaleMode === 'CROP') {
        if (!main.imageTransform) throw new GateError('export.crop', at, 'missing matrix');
        try { transform = inverse(main.imageTransform); }
        catch { throw new GateError('export.crop', at, 'degenerate matrix'); }
      }
      return { id: main.imageHash, mode: main.scaleMode, ...(transform && { transform }),
        ...((main.opacity ?? 1) !== 1 && { opacity: main.opacity }) };
    };
    const decorate = (scene: Container, at: string, transform: Shape['transform'], w: number, h: number, root = false) => {
      try {
        const main = onePaint(scene.fills, at + '/fills');
        const outline = solid(onePaint(scene.strokes, at + '/strokes'), at + '/strokes');
        const before: Shape[] = [], after: Shape[] = [];
        const base = { kind: 'rect' as const, visible: true, locked: scene.locked, opacity: 1, w, h, transform };
        const radii = [scene.topLeftRadius, scene.topRightRadius, scene.bottomRightRadius, scene.bottomLeftRadius];
        const radius = typeof scene.cornerRadius === 'number' ? scene.cornerRadius : Math.min(...radii);
        const corner = Math.min(Math.max(0, radius), w/2, h/2);
        if ((main || outline) && (typeof scene.cornerRadius === 'symbol' || scene.cornerSmoothing))
          warning(scene, 'export.frame-corners', at + '/cornerRadius');
        let background: Solid | undefined;
        if (main) {
          const gradient = isGradientPaint(main) ? readGradient(main, w, h, at + '/fills') : undefined;
          const image = main.type === 'IMAGE' ? readImage(main, at + '/fills', scene.name) : undefined;
          const fill = !gradient && !image ? solid(main, at + '/fills') : undefined;
          if (root && !corner && fill && scene.visible) background = fill;
          else before.push({ ...base, id: scene.id + ':fill', name: packetName(scene.name + ' · фон'), corner,
            ...(gradient && {gradient}), ...(image && {image}), ...(fill && {fill}) });
        }
        if (outline) {
          if (typeof scene.strokeWeight !== 'number' || [scene.strokeTopWeight,scene.strokeRightWeight,
            scene.strokeBottomWeight,scene.strokeLeftWeight].some(value => value !== undefined && value !== scene.strokeWeight))
            throw new GateError('export.stroke', at + '/strokes', 'nonuniform width');
          const offset = scene.strokeWeight * (scene.strokeAlign === 'INSIDE' ? .5 : scene.strokeAlign === 'OUTSIDE' ? -.5 : 0);
          if (w-2*offset < .01 || h-2*offset < .01) throw new GateError('export.stroke', at + '/strokes', 'width exceeds frame');
          const stroke = readStroke(scene, outline, at + '/strokes', true);
          after.push({ ...base, id: scene.id + ':stroke', name: packetName(scene.name + ' · обводка'), w:w-2*offset, h:h-2*offset,
            transform:multiply(transform,[[1,0,offset],[0,1,offset]]), corner:Math.max(0,corner-offset), stroke });
        }
        return { before, after, background };
      } catch (error) {
        if (error instanceof GateError) error.layerName ??= scene.name;
        throw error;
      }
    };
    const visit = (scene: SceneNode, at: string, depth: number): Node[] => {
      const result = attempt(() => readLayer(scene, at, depth), at, scene.name);
      return result ? [result] : [];
    };
    const readLayer = (scene: SceneNode, at: string, depth: number): Node => {
      if (++count > LIMITS.nodes || depth > EXCHANGE_LIMITS.groupDepth) throw new GateError('export.node-budget', at);
      checkAppearance(scene, at, record, supportsEffects(scene));
      const common = { id: scene.id, name: packetName(scene.name), locked: scene.locked, visible: scene.visible };
      if (scene.type === 'GROUP') {
        const line = markerHint(scene);
        const shaft = scene.children[0];
        if (line && shaft?.type === 'LINE') {
          const outline = solid(onePaint(shaft.strokes, at + '/stroke'), at + '/stroke');
          const transform = multiply(toCanvas, shaft.absoluteTransform);
          if (outline && rigid(transform)) {
            const item: Shape = { ...common, kind: 'line', w: shaft.width, h: 0, opacity: scene.opacity * (line.opacity ?? 1), transform,
              markers: line.markers, stroke: { ...readStroke(shaft, outline, at + '/stroke'), opacity:line.strokeOpacity ?? outline.opacity } };
            writeRecovery(item, recoverNative(api, scene));
            return item;
          }
        }
        if (scene.opacity !== 1) record(new GateError('export.group-opacity', at + '/opacity', String(scene.opacity)), at, scene.name);
        if (!scene.children.length) throw new GateError('export.empty-group', at);
        return { ...common, kind: 'group', children: scene.children.flatMap((child, i) => visit(child, at + '/children/' + i, depth + 1)) };
      }
      const clipped = scene.type === 'FRAME' && scene.getPluginData(CLIP_TEXT_BOX) === '1';
      if (isContainer(scene) && !clipped) {
        checkContainer(scene, at);
        const transform = multiply(toCanvas, scene.absoluteTransform);
        if (!rigid(transform)) throw new GateError('export.affine', at + '/transform');
        const { before, after } = attempt(() => decorate(scene, at, transform, scene.width, scene.height), at, scene.name)
          ?? { before: [], after: [] };
        const children = [...before, ...scene.children.flatMap((child, i) => visit(child, at + '/children/' + i, depth + 1)), ...after];
        // The exchange model requires a nonempty group. An empty transparent
        // frame remains selectable as a transparent rectangle with its bounds.
        if (!children.length) return { ...common, kind: 'rect', w: scene.width, h: scene.height, transform, opacity: 1 };
        count += before.length + after.length;
        if (count > LIMITS.nodes) throw new GateError('export.node-budget', at);
        return { ...common, kind: 'group', children };
      }
      if (scene.type !== 'TEXT' && scene.type !== 'RECTANGLE' && scene.type !== 'ELLIPSE' && scene.type !== 'VECTOR' && scene.type !== 'LINE' &&
          scene.type !== 'POLYGON' && scene.type !== 'STAR' && !clipped) {
        return reject(at, scene.type);
      }
      const transform = multiply(toCanvas, scene.absoluteTransform);
      if (!rigid(transform)) throw new GateError('export.affine', at + '/transform');
      const leaf = { ...common, w: scene.width, h: scene.height, transform, opacity: scene.opacity };
      if (scene.type === 'TEXT' || clipped) {
        const body = scene.type === 'FRAME' ? clipChild(scene, at) : scene;
        if (body !== scene) checkAppearance(body, at, record);
        const fill = typeof body.fills === 'symbol' ? undefined : onePaint(body.fills, at + '/fill');
        const gradient = isGradientPaint(fill) ? fill : undefined;
        const text = readText(api, body, at, fonts.read, diagnostics, record, gradient);
        const projected = gradient && gradientInBox(readGradient(gradient, body.width, body.height, at + '/gradient'),
          body.width, body.height, leaf.w, leaf.h);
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
      const main = scene.type === 'LINE' ? undefined : onePaint(scene.fills, at + '/fill');
      const outline = solid(onePaint(scene.strokes, at + '/stroke'), at + '/stroke');
      const stroke = outline && readStroke(scene, outline, at + '/stroke');
      if (scene.type === 'RECTANGLE' && (typeof scene.cornerRadius !== 'number' || scene.cornerSmoothing)) return reject(at, 'corners');
      if (scene.type === 'ELLIPSE' && (scene.arcData.innerRadius ||
        scene.arcData.endingAngle - scene.arcData.startingAngle < 2 * Math.PI - 1e-5)) return reject(at, 'elliptical arc');
      if (scene.type === 'VECTOR' && (vectorEdges += scene.vectorNetwork.segments.length) > VECTOR_LIMITS.totalCommands) {
        throw new GateError('export.vector', at + '/vector', 'document vector budget');
      }
      const curved = scene.type === 'VECTOR' ? readQuadraticRectangle(scene, Boolean(main)) : undefined;
      const parametric = scene.type === 'POLYGON' || scene.type === 'STAR' ? readParametricVector(scene, at + '/vector') : undefined;
      const vector = scene.type === 'VECTOR' && !curved ? readEditableVector(scene, Boolean(main), at + '/vector') : parametric?.vector;
      let image: ImageRef | undefined;
      let fill, gradient;
      if (main?.type === 'IMAGE') {
        if (parametric) return reject(at + '/image', 'photo on a parametrically bounded shape');
        image = readImage(main, at + '/image', scene.name);
      } else if (isGradientPaint(main)) {
        gradient = readGradient(main, leaf.w, leaf.h, at + '/gradient');
        if (parametric) gradient = gradientInBox(gradient, leaf.w, leaf.h, parametric.w, parametric.h);
      } else fill = solid(main, at + '/fill');
      const shape: Shape = {
        ...leaf, kind: scene.type === 'ELLIPSE' ? 'ellipse' : scene.type === 'LINE' ? 'line' : vector ? 'vector' : 'rect',
        ...(parametric && { w: parametric.w, h: parametric.h }),
        ...(vector && { vector }),
        ...(scene.type === 'RECTANGLE' && { corner: scene.cornerRadius as number }),
        ...curved, ...(image && { image }), ...(fill && { fill }), ...(gradient && { gradient }), ...(stroke && { stroke }),
      };
      if (supportsEffects(scene)) {
        const ancestors = scene.parent?.type === 'GROUP' ? scene.parent.absoluteTransform : frame.absoluteTransform;
        const axesMatch = [frame.absoluteTransform, ancestors].every(matrix =>
          Math.abs(matrix[0][0] - 1) < 1e-5 && Math.abs(matrix[1][1] - 1) < 1e-5 &&
          Math.abs(matrix[0][1]) < 1e-5 && Math.abs(matrix[1][0]) < 1e-5);
        const effects = readEffects(scene.effects, shape, at + '/effects', axesMatch);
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
    const { before, after, background } = attempt(() => decorate(frame, path, [[1,0,0],[0,1,0]], width, height, true), path, frame.name)
      ?? { before: [], after: [], background: undefined };
    let nodes = [...before, ...frame.children.flatMap((child, i) => visit(child, path + '/nodes/' + i, 0)), ...after];
    if (!frame.visible && nodes.length) {
      warning(frame, 'export.canvas-hidden', path + '/visible');
      nodes = [{ id:frame.id+':hidden', name:packetName(frame.name), kind:'group', visible:false, locked:frame.locked, children:nodes }];
      count++;
    }
    count += before.length + after.length;
    if (count > LIMITS.nodes) throw new GateError('export.node-budget', path);
    return [{ id: frame.id, name: packetName(frame.name), kind: frame.getPluginData(TEMPLATE_FRAME) === '1' ? 'template' : 'card', slides: [{
      id: frame.id, name: packetName(frame.name), width, height, ...(background && { background }), nodes,
    }] }];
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
  const images = new Map<string, { id: string; width: number; height: number }>();
  const encoder = createExchangeEncoder({ limits: LIMITS, hashStats });
  const readMs = Date.now() - started;
  const rasterStarted = Date.now();
  const capabilities = new Set<string>();
  let pixels = 0, inputBytes = 0, inputPixels = 0, inputReferenced = 0;
  let outputBytes = 0, outputReferenced = 0, referencedPixels = 0;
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
      referencedPixels += imagePixels * references;
      inputPixels += imagePixels;
      if (referencedPixels > EXCHANGE_LIMITS.referencedImagePixels || inputPixels > EXCHANGE_LIMITS.totalImagePixels) {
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
        const maximum = Math.min(EXCHANGE_LIMITS.assetBytes, EXCHANGE_LIMITS.totalAssetBytes - outputBytes,
          Math.floor((EXCHANGE_LIMITS.referencedAssetBytes - outputReferenced) / references));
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
      const { id, codec, width, height, added } = encoder.addAsset(bytes, path);
      outputReferenced += bytes.length * references;
      if (added) {
        outputBytes += bytes.length;
        pixels += imagePixels;
      }
      if (pixels > EXCHANGE_LIMITS.totalImagePixels || outputReferenced > EXCHANGE_LIMITS.referencedAssetBytes) {
        record(new GateError('export.asset-budget'), path, layerName);
        break;
      }
      capabilities.add('raster.' + codec);
      images.set(hash, { id, width, height });
    } catch (error) {
      checkpoint(signal);
      record(error, path, layerName);
    }
  }
  const rekey = (node: Node, at: string): Node => {
    if (node.kind === 'group') return { ...node, children: node.children.map((child, index) => rekey(child, at + '/children/' + index)) };
    if (node.kind === 'text' || !node.image) return node;
    const asset = images.get(node.image.id);
    if (!asset) return node;
    if (node.image.transform && !cropFields(node.image.transform, node.w, node.h, asset)) {
      record(new GateError('export.crop', at + '/image/transform', 'skew, aspect ratio or zoom'), at, node.name);
    }
    return { ...node, image: { ...node.image, id: asset.id } };
  };
  documentList = documentList.map((doc, d) => ({ ...doc, slides: doc.slides.map((slide, s) => ({
    ...slide, nodes: slide.nodes.map((node, n) => rekey(node, '/documents/' + d + '/slides/' + s + '/nodes/' + n)),
  })) }));
  requireCompatible();
  const time = Date.now();
  if (diagnostics.length > LIMITS.diagnostics) {
    const important = new Set(['export.frame-clip-projection','export.frame-corners','export.component-copy','export.font-axes']);
    const first = new Set<string>();
    const representatives = diagnostics.filter(entry => {
      if (!important.has(entry.code) || first.has(entry.code)) return false;
      first.add(entry.code); return true;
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
  return { bytes: encoded.bytes,
    fileName: exchangeDownloadName(documentList[0].name, 'kartofx', documentList.length - 1), count: documentList.length, diagnostics, readMs, rasterMs: time - rasterStarted,
    encodeMs: readbackStarted - time, readbackMs: Date.now() - readbackStarted };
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
