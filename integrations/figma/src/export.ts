import { EXCHANGE_FORMAT, EXCHANGE_LIMITS, decodeExchange, encodeExchange, typographyEnvelope } from '../../../src/exchange/index.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { checkpoint, GateError, inverse, multiply, rigid, type AbortSignal, type Document, type Node, type Solid, type Text, type TextStyle } from './model.ts';
import { decodeRaster } from './raster.ts';
import { LIMITS, PNG_BYTES, sha256Hex } from './protocol.ts';
import { tick } from './preflight.ts';

const reject = (path: string, detail?: string): never => { throw new GateError('export.unsupported', path, detail); };
const hex = ({ r, g, b }: RGB) => '#' + [r, g, b].map(n => Math.round(n * 255).toString(16).padStart(2, '0')).join('');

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
  return { color: hex(paint.color), opacity: paint.opacity ?? 1 };
}

const TEXT_FIELDS = [
  'fontName', 'fontSize', 'fills', 'lineHeight', 'letterSpacing', 'textDecoration', 'textCase',
  'listOptions', 'listSpacing', 'indentation', 'textDecorationStyle', 'hyperlink', 'openTypeFeatures',
  'textDecorationThickness', 'textDecorationOffset', 'textDecorationColor', 'textDecorationSkipInk',
] as const;

function readText(node: TextNode, path: string): Text {
  if (node.hasMissingFont || node.textTruncation !== 'DISABLED' || node.paragraphSpacing || node.paragraphIndent ||
      node.strokes.length || node.textAutoResize !== 'NONE' || node.hangingPunctuation || node.hangingList ||
      (node.leadingTrim && node.leadingTrim !== 'NONE')) reject(path, 'text font, sizing, paragraph, stroke or truncation');
  if (node.characters.length > EXCHANGE_LIMITS.textUnitsPerLayer) throw new GateError('export.text-size', path);
  const segments = node.getStyledTextSegments([...TEXT_FIELDS]);
  if (segments.length > EXCHANGE_LIMITS.runsPerLayer) throw new GateError('export.text-size', path);
  type Style = Pick<StyledTextSegment, 'fontName' | 'fontSize' | 'fills' | 'lineHeight' | 'letterSpacing' |
    'textDecoration' | 'textCase'> &
    Partial<Pick<StyledTextSegment, 'textDecorationStyle' | 'textDecorationColor'>>;

  const style = (data: Style): TextStyle => {
    const { fontName, fontSize, lineHeight, letterSpacing, textDecoration, textCase } = data;
    if (fontName.variationSettings && Object.keys(fontName.variationSettings).length) return reject(path, 'variable font axes');
    if (textCase !== 'ORIGINAL' && textCase !== 'UPPER' && textCase !== 'LOWER') return reject(path, 'text case');
    const fill = solid(onePaint(data.fills, path), path);
    const pattern = data.textDecorationStyle;
    const paint = data.textDecorationColor?.value;
    const color = paint && paint !== 'AUTO' && solid(onePaint([paint], path), path);
    const underline = textDecoration === 'UNDERLINE' &&
      (pattern === 'DOTTED' || pattern === 'WAVY' || color) ? {
        ...(pattern && pattern !== 'SOLID' && { pattern }),
        ...(color && { color }),
      } : undefined;
    return {
      font: { family: fontName.family, style: fontName.style }, size: fontSize, ...(fill && { fill }),
      lineHeight: lineHeight.unit === 'AUTO' ? 'auto' : lineHeight.unit === 'PIXELS' ? lineHeight.value / fontSize : lineHeight.value / 100,
      letterSpacing: letterSpacing.unit === 'PIXELS' ? letterSpacing.value : letterSpacing.value * fontSize / 100,
      decoration: textDecoration, textCase, ...(underline && { underline }),
    };
  };
  const runs = segments.map(segment => {
    if (segment.indentation || segment.hyperlink || Object.keys(segment.openTypeFeatures ?? {}).length ||
        (segment.listOptions.type !== 'NONE' && segment.listSpacing) ||
        (segment.textDecorationThickness && segment.textDecorationThickness.unit !== 'AUTO') ||
        (segment.textDecorationOffset && segment.textDecorationOffset.unit !== 'AUTO') ||
        segment.textDecorationSkipInk) reject(path, 'text indent, spacing, links or decoration');
    return { start: segment.start, end: segment.end, ...style(segment) };
  });
  const first = segments[0];
  const base = first ? style(first) :
    typeof node.fontName !== 'symbol' && typeof node.fontSize !== 'symbol' && typeof node.fills !== 'symbol' &&
      typeof node.lineHeight !== 'symbol' && typeof node.letterSpacing !== 'symbol' &&
      typeof node.textDecoration !== 'symbol' && typeof node.textCase !== 'symbol'
      ? style({ fontName: node.fontName, fontSize: node.fontSize, fills: [...node.fills], lineHeight: node.lineHeight,
          letterSpacing: node.letterSpacing, textDecoration: node.textDecoration, textCase: node.textCase,
          textDecorationStyle: typeof node.textDecorationStyle === 'symbol' ? reject(path, 'mixed empty decoration') : node.textDecorationStyle,
          textDecorationColor: typeof node.textDecorationColor === 'symbol' ? reject(path, 'mixed empty decoration') : node.textDecorationColor })
      : reject(path, 'mixed empty text');
  const value = node.characters;
  const paragraphs = readLists(value, segments, path);
  return { value, base, runs, align: node.textAlignHorizontal, vertical: node.textAlignVertical,
    ...(paragraphs.length && { paragraphs }) };
}

function readLists(value: string, segments: Pick<StyledTextSegment, 'start' | 'end' | 'listOptions'>[], path: string) {
  const paragraphs: NonNullable<Text['paragraphs']> = [];
  if (!segments.some(segment => segment.listOptions.type !== 'NONE')) return paragraphs;
  if (value.includes('\r')) return reject(path, 'list line endings');
  let index = 0;
  for (let start = 0; start < value.length;) {
    const lf = value.indexOf('\n', start);
    const end = lf === -1 ? value.length : lf;
    while (segments[index]?.end <= start) index++;
    const list = segments[index]?.listOptions.type;
    if (!list) return reject(path, 'incomplete paragraph styles');
    for (let following = index + 1; segments[following]?.start < end; following++) {
      if (segments[following].listOptions.type !== list) return reject(path, 'mixed list options within a paragraph');
    }
    if (list !== 'NONE') {
      if (start === end) return reject(path, 'empty list item');
      paragraphs.push({ start, end, list });
      if (segments.length + paragraphs.length > EXCHANGE_LIMITS.runsPerLayer) throw new GateError('export.text-size', path);
    }
    start = end + 1;
  }
  return paragraphs;
}

function checkAppearance(node: SceneNode, path: string) {
  if (('isMask' in node && node.isMask) ||
      ('blendMode' in node && node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') ||
      ('effects' in node && node.effects.some(effect => effect.visible === true))) reject(path, 'mask, blend or effects');
}

export async function exportPackage(api: PluginAPI, selection: readonly SceneNode[], signal: AbortSignal) {
  if (!selection.length || selection.length > EXCHANGE_LIMITS.documents) throw new GateError('export.selection');
  const hashes = new Map<string, number>();
  let count = 0, textUnits = 0, runs = 0, imageReferences = 0;
  let documentList: Document[] = selection.map((frame, index) => {
    const path = '/frames/' + index;
    if (frame.type !== 'FRAME') return reject(path, frame.type);
    checkAppearance(frame, path);
    if (!frame.clipsContent || !frame.visible || frame.opacity !== 1 || frame.layoutMode !== 'NONE' ||
        onePaint(frame.strokes, path) || frame.cornerRadius !== 0 || !Number.isInteger(frame.width) ||
        !Number.isInteger(frame.height)) return reject(path, 'frame clipping, visibility, opacity, layout, stroke, corner or dimensions');
    const toCanvas = inverse(frame.absoluteTransform);
    const visit = (scene: SceneNode, at: string, depth: number): Node => {
      if (++count > LIMITS.nodes || depth > EXCHANGE_LIMITS.groupDepth) throw new GateError('export.node-budget', at);
      checkAppearance(scene, at);
      const common = { id: scene.id, name: scene.name, locked: scene.locked, visible: scene.visible };
      if (scene.type === 'GROUP') {
        if (scene.opacity !== 1 || !scene.children.length) return reject(at, 'group opacity or empty group');
        return { ...common, kind: 'group', children: scene.children.map((child, i) => visit(child, at + '/children/' + i, depth + 1)) };
      }
      if (scene.type !== 'TEXT' && scene.type !== 'RECTANGLE' && scene.type !== 'ELLIPSE') return reject(at, scene.type);
      const transform = multiply(toCanvas, scene.absoluteTransform);
      if (!rigid(transform)) return reject(at, 'affine');
      const leaf = { ...common, w: scene.width, h: scene.height, transform, opacity: scene.opacity };
      if (scene.type === 'TEXT') {
        const text = readText(scene, at);
        textUnits += text.value.length;
        runs += text.runs.length + (text.paragraphs?.length ?? 0);
        if (textUnits > EXCHANGE_LIMITS.textUnits || runs > EXCHANGE_LIMITS.runs) throw new GateError('export.text-size', at);
        return { ...leaf, kind: 'text', text };
      }
      const main = onePaint(scene.fills, at + '/fill');
      const outline = solid(onePaint(scene.strokes, at + '/stroke'), at + '/stroke');
      if (outline && (scene.strokeAlign !== 'CENTER' || typeof scene.strokeWeight !== 'number' ||
          scene.dashPattern.length || scene.strokeJoin !== 'MITER')) return reject(at, 'stroke placement, joins or dash');
      const stroke = outline && { ...outline, width: scene.strokeWeight as number };
      if (scene.type === 'RECTANGLE' && (typeof scene.cornerRadius !== 'number' || scene.cornerSmoothing)) return reject(at, 'corners');
      if (scene.type === 'ELLIPSE' && (scene.arcData.innerRadius ||
        scene.arcData.endingAngle - scene.arcData.startingAngle < 2 * Math.PI - 1e-5)) return reject(at, 'elliptical arc');
      let image, fill;
      if (main?.type === 'IMAGE') {
        if (!main.imageHash || (main.scaleMode !== 'FIT' && main.scaleMode !== 'FILL') ||
            (main.opacity ?? 1) !== 1 || main.rotation ||
            Object.values(main.filters ?? {}).some(value => value !== 0)) return reject(at, 'image paint parameters');
        hashes.set(main.imageHash, (hashes.get(main.imageHash) ?? 0) + 1);
        if (hashes.size > EXCHANGE_LIMITS.assets || ++imageReferences > EXCHANGE_LIMITS.imageReferences) {
          throw new GateError('export.asset-budget', at);
        }
        image = { id: main.imageHash, mode: main.scaleMode };
      } else fill = solid(main, at + '/fill');
      return {
        ...leaf, kind: scene.type === 'RECTANGLE' ? 'rect' : 'ellipse',
        ...(scene.type === 'RECTANGLE' && { corner: scene.cornerRadius as number }),
        ...(image && { image }), ...(fill && { fill }), ...(stroke && { stroke }),
      };
    };
    const background = solid(onePaint(frame.fills, path + '/background'), path + '/background');
    return { id: frame.id, name: frame.name, kind: 'card', slides: [{
      id: frame.id, name: frame.name, width: frame.width, height: frame.height,
      ...(background && { background }), nodes: frame.children.map((child, i) => visit(child, path + '/nodes/' + i, 0)),
    }] };
  });

  const images = new Map<string, string>();
  const assets = new Map<string, { bytes: Uint8Array; id: string; mime: string }>();
  const capabilities = new Set<string>();
  let total = 0, pixels = 0, referencedBytes = 0, referencedPixels = 0;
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
    const info = inspectImage(bytes, { ...EXCHANGE_LIMITS, ...LIMITS }, '/images');
    if (!info || !info.width || !info.height || (info.mime !== 'image/png' && info.mime !== 'image/jpeg')) throw new GateError('export.image-format');
    if (info.width !== size.width || info.height !== size.height) throw new GateError('export.image-dimensions');
    const id = sha256Hex(bytes);
    if (!assets.has(id)) {
      total += bytes.length;
      pixels += info.width * info.height;
      if (total > EXCHANGE_LIMITS.totalAssetBytes || pixels > EXCHANGE_LIMITS.totalImagePixels) throw new GateError('export.asset-budget');
      decodeRaster({ width: info.width, height: info.height, mime: info.mime, id, bytes });
      assets.set(id, { id, bytes, mime: info.mime });
    }
    capabilities.add('raster.' + info.codec);
    images.set(hash, id);
  }
  const rekey = (node: Node): Node => node.kind === 'group' ? { ...node, children: node.children.map(rekey) } :
    node.kind !== 'text' && node.image ? { ...node, image: { ...node.image, id: images.get(node.image.id)! } } : node;
  documentList = documentList.map(doc => ({ ...doc, slides: doc.slides.map(slide => ({ ...slide, nodes: slide.nodes.map(rekey) })) }));
  const time = Date.now();
  const encoded = encodeExchange({
    format: EXCHANGE_FORMAT, ...typographyEnvelope(documentList, [...capabilities]), createdAt: new Date().toISOString(),
    producer: { id: 'figma', version: 'f2.1' }, diagnostics: [],
    documents: documentList, assets: [...assets.values()],
  }, { limits: LIMITS });
  decodeExchange(encoded.bytes, { limits: LIMITS });
  return { bytes: encoded.bytes, encodeMs: Date.now() - time, count: documentList.length };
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
