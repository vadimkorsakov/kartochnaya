import { markerHint } from './marked-line.ts';
import { recoveryWriter } from '../../../src/exchange/recovery.mjs';
import { recoverNative } from './recovery.ts';
import { readEffects, supportsEffects } from './effects.ts';
import { cropFields } from '../../../src/exchange/image-crop.mjs';
import { readStroke } from './stroke.ts';
import { colorHex, gradientInBox, isGradientPaint, readGradient } from './gradient.ts';
import { readEditableVector, readParametricVector, samePaints } from './vector.ts';
import { EXCHANGE_FORMAT, EXCHANGE_LIMITS, createExchangeEncoder, decodeExchange, typographyEnvelope } from '../../../src/exchange/index.mjs';
import { VECTOR_LIMITS } from '../../../src/exchange/vector-path.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { checkpoint, GateError, inverse, multiply, rigid, SERIES_FRAME, TEMPLATE_FRAME, type AbortSignal, type Diagnostic, type Document, type ImageRef, type Node, type Shape, type Solid, type Text, type TextStyle } from './model.ts';
import { exportFontChecks } from './fonts.ts';
import { CLIP_TEXT_BOX, clipChild } from './text-box.ts';
import { readLists } from './lists.ts';
import { decodeRaster } from './raster.ts';
import type { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { LIMITS, PNG_BYTES } from './protocol.ts';
import { tick } from './preflight.ts';
import { readQuadraticRectangle } from './quadratic-rectangle.ts';

const reject = (path: string, detail?: string): never => { throw new GateError('export.unsupported', path, detail); };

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

function readText(api: PluginAPI, node: TextNode, path: string, readFont: ExportFont,
  warnings: ExportWarning[], gradient?: GradientPaint): Text {
  const checks: [string, unknown, unknown][] = [
    ['hasMissingFont', node.hasMissingFont, false], ['textTruncation', node.textTruncation, 'DISABLED'],
    ['paragraphSpacing', node.paragraphSpacing, 0], ['paragraphIndent', node.paragraphIndent, 0],
    ['strokes', node.strokes.length, 0],
    ['hangingPunctuation', Boolean(node.hangingPunctuation), false], ['hangingList', Boolean(node.hangingList), false],
    ['leadingTrim', node.leadingTrim ?? 'NONE', 'NONE'],
  ];
  for (const [field, actual, expected] of checks) {
    if (actual !== expected && actual !== undefined) reject(path + '/' + field, field + ' = ' + String(actual));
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
    const font = readFont(fontName, at + '/font');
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
      lineHeight: lineHeight.unit === 'AUTO' ? 'auto' : lineHeight.unit === 'PIXELS' ? lineHeight.value / fontSize : lineHeight.value / 100,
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
      if (unsupported) reject(at + '/' + field, detail(field, segment[field]));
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

function checkAppearance(node: SceneNode, path: string, effectsSupported = false) {
  if (('isMask' in node && node.isMask) ||
      ('blendMode' in node && node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') ||
      (!effectsSupported && 'effects' in node && node.effects.some(effect => effect.visible === true))) reject(path, 'mask, blend or effects');
}

export async function exportPackage(api: PluginAPI, selection: readonly SceneNode[], signal: AbortSignal, hashStats?: Sha256Stats,
  { series = false, name }: { series?: boolean; name?: string } = {}) {
  const started = Date.now();
  if (!selection.length || selection.length > (series ? EXCHANGE_LIMITS.slides : EXCHANGE_LIMITS.documents)) {
    throw new GateError('export.selection');
  }
  if (series && selection.some(frame => frame.getPluginData(TEMPLATE_FRAME) === '1')) {
    throw new GateError('export.series-template');
  }
  const fonts = exportFontChecks(api);
  const hashes = new Map<string, number>();
  const diagnostics: ExportWarning[] = [];
  const writeRecovery = recoveryWriter();
  let count = 0, textUnits = 0, runs = 0, imageReferences = 0, vectorEdges = 0;
  let documentList: Document[] = selection.map((frame, index) => {
    const path = '/frames/' + index;
    if (frame.type !== 'FRAME') return reject(path, frame.type);
    checkAppearance(frame, path);
    if (!frame.clipsContent || !frame.visible || frame.opacity !== 1 || frame.layoutMode !== 'NONE' ||
        onePaint(frame.strokes, path) || frame.cornerRadius !== 0 || !Number.isInteger(frame.width) ||
        !Number.isInteger(frame.height)) return reject(path, 'frame clipping, visibility, opacity, layout, stroke, corner or dimensions');
    const toCanvas = inverse(frame.absoluteTransform);
    const visit = (scene: SceneNode, at: string, depth: number): Node => {
      try {
        return readLayer(scene, at, depth);
      } catch (error) {
        if (error instanceof GateError) error.layerName ??= scene.name;
        throw error;
      }
    };
    const readLayer = (scene: SceneNode, at: string, depth: number): Node => {
      if (++count > LIMITS.nodes || depth > EXCHANGE_LIMITS.groupDepth) throw new GateError('export.node-budget', at);
      checkAppearance(scene, at, supportsEffects(scene));
      const common = { id: scene.id, name: scene.name, locked: scene.locked, visible: scene.visible };
      if (scene.type === 'GROUP') {
        const markers = markerHint(scene);
        const shaft = scene.children[0];
        if (markers && shaft?.type === 'LINE') {
          const outline = solid(onePaint(shaft.strokes, at + '/stroke'), at + '/stroke');
          const transform = multiply(toCanvas, shaft.absoluteTransform);
          if (outline && rigid(transform)) {
            const item: Shape = { ...common, kind: 'line', w: shaft.width, h: 0, opacity: scene.opacity, transform,
              markers, stroke: readStroke(shaft, outline, at + '/stroke') };
            writeRecovery(item, recoverNative(api, scene));
            return item;
          }
        }
        if (scene.opacity !== 1 || !scene.children.length) return reject(at, 'group opacity or empty group');
        return { ...common, kind: 'group', children: scene.children.map((child, i) => visit(child, at + '/children/' + i, depth + 1)) };
      }
      const clipped = scene.type === 'FRAME' && scene.getPluginData(CLIP_TEXT_BOX) === '1';
      if (scene.type !== 'TEXT' && scene.type !== 'RECTANGLE' && scene.type !== 'ELLIPSE' && scene.type !== 'VECTOR' && scene.type !== 'LINE' &&
          scene.type !== 'POLYGON' && scene.type !== 'STAR' && !clipped) {
        return reject(at, scene.type);
      }
      const transform = multiply(toCanvas, scene.absoluteTransform);
      if (!rigid(transform)) return reject(at, 'affine');
      const leaf = { ...common, w: scene.width, h: scene.height, transform, opacity: scene.opacity };
      if (scene.type === 'TEXT' || clipped) {
        const body = scene.type === 'FRAME' ? clipChild(scene, at) : scene;
        checkAppearance(body, at);
        const fill = typeof body.fills === 'symbol' ? undefined : onePaint(body.fills, at + '/fill');
        const gradient = isGradientPaint(fill) ? fill : undefined;
        const text = readText(api, body, at, fonts.read, diagnostics, gradient);
        const projected = gradient && gradientInBox(readGradient(gradient, body.width, body.height, at + '/gradient'),
          body.width, body.height, leaf.w, leaf.h);
        if (clipped) text.clip = true;
        textUnits += text.value.length;
        runs += text.runs.length + (text.paragraphs?.length ?? 0);
        if (textUnits > EXCHANGE_LIMITS.textUnits || runs > EXCHANGE_LIMITS.runs) throw new GateError('export.text-size', at);
        const item = { ...leaf, kind: 'text' as const, text, ...(projected && { gradient: projected }) };
        writeRecovery(item, recoverNative(api, scene));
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
        if (!main.imageHash || main.scaleMode === 'TILE' || main.rotation ||
            Object.values(main.filters ?? {}).some(value => value !== 0)) return reject(at + '/image', 'image paint parameters');
        hashes.set(main.imageHash, (hashes.get(main.imageHash) ?? 0) + 1);
        if (hashes.size > EXCHANGE_LIMITS.assets || ++imageReferences > EXCHANGE_LIMITS.imageReferences) {
          throw new GateError('export.asset-budget', at);
        }
        let transform;
        if (main.scaleMode === 'CROP') {
          if (!main.imageTransform) throw new GateError('export.crop', at + '/image', 'missing matrix');
          try { transform = inverse(main.imageTransform); }
          catch { throw new GateError('export.crop', at + '/image', 'degenerate matrix'); }
        }
        image = { id: main.imageHash, mode: main.scaleMode, ...(transform && { transform }),
          ...((main.opacity ?? 1) !== 1 && { opacity: main.opacity }) };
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
    const background = solid(onePaint(frame.fills, path + '/background'), path + '/background');
    return { id: frame.id, name: frame.name, kind: frame.getPluginData(TEMPLATE_FRAME) === '1' ? 'template' : 'card', slides: [{
      id: frame.id, name: frame.name, width: frame.width, height: frame.height,
      ...(background && { background }), nodes: frame.children.map((child, i) => visit(child, path + '/nodes/' + i, 0)),
    }] };
  });

  if (series) {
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
    documentList = [{ ...first, name: name?.trim() || title, slides: documentList.flatMap(doc => doc.slides) }];
  }

  await fonts.verify();
  checkpoint(signal);
  const images = new Map<string, { id: string; width: number; height: number }>();
  const encoder = createExchangeEncoder({ limits: LIMITS, hashStats });
  const readMs = Date.now() - started;
  const rasterStarted = Date.now();
  const capabilities = new Set<string>();
  let pixels = 0, referencedBytes = 0, referencedPixels = 0;
  for (const [hash, references] of hashes) {
    await tick();
    checkpoint(signal);
    const source = api.getImageByHash(hash);
    if (!source) throw new GateError('export.image-missing');
    const size = await source.getSizeAsync();
    checkpoint(signal);
    const imagePixels = size.width * size.height;
    if (!Number.isInteger(size.width) || size.width < 1 || size.width > LIMITS.imageDimension ||
        !Number.isInteger(size.height) || size.height < 1 || size.height > LIMITS.imageDimension ||
        imagePixels > LIMITS.imagePixels ||
        (referencedPixels += imagePixels * references) > EXCHANGE_LIMITS.referencedImagePixels) {
      throw new GateError('export.asset-budget');
    }
    const bytes = await source.getBytesAsync();
    checkpoint(signal);
    if (bytes.length > EXCHANGE_LIMITS.assetBytes ||
        (referencedBytes += bytes.length * references) > EXCHANGE_LIMITS.referencedAssetBytes) {
      throw new GateError('export.asset-budget');
    }
    const { id, codec, width, height, mime, added } = encoder.addAsset(bytes, '/images');
    if (width !== size.width || height !== size.height) throw new GateError('export.image-dimensions');
    if (added) {
      pixels += imagePixels;
      if (pixels > EXCHANGE_LIMITS.totalImagePixels) throw new GateError('export.asset-budget');
      decodeRaster({ width, height, mime, id, bytes });
    }
    capabilities.add('raster.' + codec);
    images.set(hash, { id, width, height });
  }
  const rekey = (node: Node, at: string): Node => {
    if (node.kind === 'group') return { ...node, children: node.children.map((child, index) => rekey(child, at + '/children/' + index)) };
    if (node.kind === 'text' || !node.image) return node;
    const asset = images.get(node.image.id)!;
    if (node.image.transform && !cropFields(node.image.transform, node.w, node.h, asset)) {
      throw new GateError('export.crop', at + '/image/transform', 'skew, aspect ratio or zoom', node.name);
    }
    return { ...node, image: { ...node.image, id: asset.id } };
  };
  documentList = documentList.map((doc, d) => ({ ...doc, slides: doc.slides.map((slide, s) => ({
    ...slide, nodes: slide.nodes.map((node, n) => rekey(node, '/documents/' + d + '/slides/' + s + '/nodes/' + n)),
  })) }));
  const time = Date.now();
  if (diagnostics.length > LIMITS.diagnostics) {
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
  decodeExchange(encoded.bytes, { limits: LIMITS, hashStats });
  return { bytes: encoded.bytes, count: documentList.length, diagnostics, readMs, rasterMs: time - rasterStarted,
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
