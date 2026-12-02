import {
  FORMAT, LIMITS, VERSION, inverse, multiply, raster, readMetadata, validatePacket,
} from '../exchange.ts';
import type { Diagnostic, Font, Leaf, Matrix, Node, Packet, Run, Slide, Solid, Text } from '../exchange.ts';

const LAYER_KEY = 'f0-layer-v1';
const FRAME_KEY = 'f0-frame-v1';
const fontKey = (font: Font) => JSON.stringify([font.family, font.style]);
const rgb = (color: string): RGB => ({
  r: parseInt(color.slice(1, 3), 16) / 255, g: parseInt(color.slice(3, 5), 16) / 255, b: parseInt(color.slice(5, 7), 16) / 255,
});
const hex = (color: RGB) => '#' + [color.r, color.g, color.b].map(n => Math.round(n * 255).toString(16).padStart(2, '0')).join('');
const paint = (fill: Solid): SolidPaint => ({ type: 'SOLID', color: rgb(fill.color), opacity: fill.opacity });
const solid = (fill: SolidPaint): Solid => ({ color: hex(fill.color), opacity: fill.opacity ?? 1 });
const lineHeight = (style: Text['base']): LineHeight => style.lineHeight === 'auto' ? { unit: 'AUTO' } :
  { unit: 'PERCENT', value: style.lineHeight * 100 };
const spacing = (style: Text['base']): LetterSpacing => ({ unit: 'PIXELS', value: style.letterSpacing });
const names = (nodes: Node[]): Font[] => nodes.flatMap(node => node.kind === 'group' ? names(node.children) :
  node.text ? [node.text.base.font, ...node.text.runs.map(run => run.font)] : []);

function privateData(node: SceneNode, key: string, warn: (code: string) => void) {
  try { return node.getPluginData(key); }
  catch { warn('private-metadata-unavailable'); return ''; }
}

function metadata(text: string) {
  if (!text || text.length > LIMITS.meta) return undefined;
  try { return readMetadata(JSON.parse(text)); } catch { return undefined; }
}

export async function preflightFonts(api: PluginAPI, packet: Packet, fallback?: Font) {
  const fonts = new Map(packet.documents.flatMap(d => d.slides.flatMap(s => names(s.nodes))).map(f => [fontKey(f), f]));
  if (!fonts.size) return { fonts, diagnostics: [] as Diagnostic[] };
  const available = new Set((await api.listAvailableFontsAsync()).map(f => fontKey(f.fontName)));
  const diagnostics: Diagnostic[] = [];
  if (fallback && !available.has(fontKey(fallback))) throw new Error('Шрифт замены недоступен: ' + fontKey(fallback));
  for (const [key, font] of fonts) {
    if (available.has(key)) continue;
    if (!fallback) diagnostics.push({ code: 'font-missing', detail: font.family + ' / ' + font.style });
    else {
      fonts.set(key, fallback);
      diagnostics.push({ code: 'font-substituted', detail: font.family + ' / ' + font.style + ' → ' + fallback.family + ' / ' + fallback.style });
    }
  }
  if (diagnostics.some(d => d.code === 'font-missing')) return { fonts, diagnostics };
  const unique = new Map([...fonts.values()].map(font => [fontKey(font), font]));
  for (const font of unique.values()) await api.loadFontAsync(font);
  return { fonts, diagnostics };
}

function applyText(node: TextNode, text: Text, w: number, h: number, fonts: Map<string, Font>) {
  const base = text.base;
  node.fontName = fonts.get(fontKey(base.font))!;
  node.fontSize = base.size;
  node.characters = text.value;
  node.textAutoResize = 'NONE';
  node.resize(w, h);
  node.textAlignHorizontal = text.align;
  node.textAlignVertical = text.vertical;
  node.fills = base.fill ? [paint(base.fill)] : [];
  node.lineHeight = lineHeight(base);
  node.letterSpacing = spacing(base);
  node.textDecoration = base.decoration;
  node.textCase = base.textCase ?? 'ORIGINAL';
  for (const run of text.runs) {
    const { start, end } = run;
    node.setRangeFontName(start, end, fonts.get(fontKey(run.font))!);
    node.setRangeFontSize(start, end, run.size);
    node.setRangeFills(start, end, run.fill ? [paint(run.fill)] : []);
    node.setRangeLineHeight(start, end, lineHeight(run));
    node.setRangeLetterSpacing(start, end, spacing(run));
    node.setRangeTextDecoration(start, end, run.decoration);
    node.setRangeTextCase(start, end, run.textCase ?? 'ORIGINAL');
  }
}

export async function createFrames(api: PluginAPI, input: unknown, fallback?: Font) {
  const { packet, bytes } = validatePacket(input);
  const { fonts, diagnostics } = await preflightFonts(api, packet, fallback);
  if (diagnostics.some(d => d.code === 'font-missing')) {
    return { frames: [], diagnostics: [...packet.diagnostics, ...diagnostics], missingFonts: true };
  }
  const created: SceneNode[] = [];
  const remember = <T extends SceneNode>(node: T): T => { created.push(node); return node; };
  const frames: FrameNode[] = [];
  const imageHashes = new Map<string, string>();
  let x = api.viewport.center.x;
  const y = api.viewport.center.y;
  try {
    for (const doc of packet.documents) {
      for (const slide of doc.slides) {
        const frame = remember(api.createFrame());
        frames.push(frame);
        frame.name = slide.name;
        frame.resize(slide.width, slide.height);
        frame.fills = slide.background ? [paint(slide.background)] : [];
        frame.clipsContent = true;
        frame.x = x;
        frame.y = y;
        try { frame.setPluginData(FRAME_KEY, doc.kind); }
        catch { diagnostics.push({ code: 'private-metadata-unavailable', node: slide.id }); }
        x += slide.width + 80;
        const create = (item: Node): SceneNode | undefined => {
          let node: SceneNode;
          if (item.kind === 'group') {
            const children = item.children.map(create).filter((child): child is SceneNode => child !== undefined);
            if (!children.length) { diagnostics.push({ code: 'empty-group-omitted', node: item.id }); return; }
            node = remember(api.group(children, frame));
          } else {
            const shape = remember(item.kind === 'rect' ? api.createRectangle() :
              item.kind === 'ellipse' ? api.createEllipse() : api.createText());
            frame.appendChild(shape);
            if (shape.type === 'TEXT' && item.text) applyText(shape, item.text, item.w, item.h, fonts);
            else {
              shape.resize(item.w, item.h);
              if (shape.type === 'RECTANGLE' && item.corner !== undefined) shape.cornerRadius = item.corner;
              shape.fills = item.fill ? [paint(item.fill)] : [];
            }
            if (item.stroke) {
              shape.strokes = [paint(item.stroke)];
              shape.strokeAlign = 'CENTER';
              shape.strokeWeight = item.stroke.width;
            }
            if (item.image) {
              let imageHash = imageHashes.get(item.image.id);
              if (!imageHash) {
                imageHash = api.createImage(bytes.get(item.image.id)!).hash;
                imageHashes.set(item.image.id, imageHash);
              }
              shape.fills = [{
                type: 'IMAGE', scaleMode: item.image.mode, imageHash,
                ...(item.image.mode === 'CROP' ? { imageTransform: item.image.transform } : {}),
              }];
            }
            shape.relativeTransform = item.transform;
            shape.opacity = item.opacity;
            node = shape;
          }
          node.name = item.name;
          node.visible = item.visible;
          node.locked = item.locked;
          const meta = readMetadata(item.meta);
          if (meta) {
            try { node.setPluginData(LAYER_KEY, JSON.stringify(meta)); }
            catch { diagnostics.push({ code: 'private-metadata-unavailable', node: item.id }); }
          }
          return node;
        };
        slide.nodes.forEach(create);
      }
    }
  } catch (error) {
    for (const node of created.reverse()) if (!node.removed) node.remove();
    throw error;
  }
  return { frames, diagnostics: [...packet.diagnostics, ...diagnostics], missingFonts: false };
}

const TEXT_FIELDS = [
  'fontName', 'fontSize', 'fills', 'lineHeight', 'letterSpacing', 'textDecoration', 'textCase',
  'listOptions', 'indentation', 'textDecorationStyle',
] as const;
function paintStack(paints: readonly Paint[] | PluginAPI['mixed'], mixed: PluginAPI['mixed'], warn: (code: string) => void) {
  if (paints === mixed) { warn('mixed-paints-approximated'); return undefined; }
  const visible = paints.filter(p => p.visible !== false);
  if (visible.length > 1) warn('multiple-paints-approximated');
  return visible[visible.length - 1];
}

function readText(node: TextNode, mixed: PluginAPI['mixed'], warn: (code: string) => void) {
  const segments = node.getStyledTextSegments([...TEXT_FIELDS]);
  const style = (data: Pick<StyledTextSegment, 'fontName' | 'fontSize' | 'fills' | 'lineHeight' | 'letterSpacing' | 'textDecoration' | 'textCase'>): Text['base'] => {
    const fill = paintStack(data.fills, mixed, warn);
    if (fill && fill.type !== 'SOLID') warn('text-paint-omitted');
    if (data.fontName.variationSettings && Object.keys(data.fontName.variationSettings).length) warn('font-axes-omitted');
    if (!['ORIGINAL', 'UPPER', 'LOWER'].includes(data.textCase)) warn('text-case-approximated');
    return {
      font: { family: data.fontName.family, style: data.fontName.style }, size: data.fontSize,
      ...(fill && fill.type === 'SOLID' ? { fill: solid(fill) } : {}),
      lineHeight: data.lineHeight.unit === 'AUTO' ? 'auto' : data.lineHeight.unit === 'PIXELS'
        ? data.lineHeight.value / data.fontSize : data.lineHeight.value / 100,
      letterSpacing: data.letterSpacing.unit === 'PIXELS' ? data.letterSpacing.value :
        data.letterSpacing.value * data.fontSize / 100,
      decoration: data.textDecoration,
      textCase: data.textCase === 'UPPER' || data.textCase === 'LOWER' ? data.textCase : 'ORIGINAL',
    };
  };
  const runs: Run[] = segments.map(s => ({ start: s.start, end: s.end, ...style(s) }));
  if (node.hasMissingFont) warn('source-font-missing');
  if (node.textAutoResize !== 'NONE') warn('text-auto-resize-baked');
  if (node.textTruncation !== 'DISABLED') warn('text-truncation-omitted');
  const nativeLists = segments.some(s => s.listOptions.type !== 'NONE' || s.indentation > 0);
  if (nativeLists) warn('figma-list-format-omitted');
  if (segments.some(s => s.textDecorationStyle && s.textDecorationStyle !== 'SOLID')) warn('decoration-approximated');
  const base = runs.length ? style(segments[0]) : node.fontName !== mixed && node.fontSize !== mixed &&
      node.fills !== mixed && node.lineHeight !== mixed && node.letterSpacing !== mixed &&
      node.textDecoration !== mixed && node.textCase !== mixed
    ? style({
      fontName: node.fontName, fontSize: node.fontSize, fills: [...node.fills], lineHeight: node.lineHeight,
      letterSpacing: node.letterSpacing, textDecoration: node.textDecoration, textCase: node.textCase,
    })
    : { font: { family: 'Inter', style: 'Regular' }, size: 12, lineHeight: 'auto', letterSpacing: 0, decoration: 'NONE' } as const;
  const text: Text = { value: node.characters, base, runs, align: node.textAlignHorizontal, vertical: node.textAlignVertical };
  return { text, nativeLists };
}

export async function exportFrames(api: PluginAPI, selection: readonly SceneNode[]): Promise<Packet> {
  const frames = selection.filter((node): node is FrameNode => node.type === 'FRAME');
  if (!frames.length || frames.length > LIMITS.documents) throw new Error('Выберите от одного до десяти фреймов');
  const diagnostics: Diagnostic[] = [];
  if (frames.length !== selection.length) diagnostics.push({ code: 'selection-filtered' });
  const assets = new Map<string, ReturnType<typeof raster>>();
  const images = new Map<string, string | undefined>();
  let nodeCount = 0, assetBytes = 0;
  const documentList: Packet['documents'] = [];
  for (const frame of frames) {
    const toCanvas = inverse(frame.absoluteTransform);
    const visit = async (scene: SceneNode, depth: number): Promise<Node | undefined> => {
      if (++nodeCount > LIMITS.nodes || depth > LIMITS.depth) throw new Error('Превышен размер дерева Figma');
      const warn = (code: string, detail?: string) =>
        diagnostics.push({ code, node: scene.id, ...(detail === undefined ? {} : { detail }) });
      const common = { id: scene.id, name: scene.name.slice(0, 200), visible: scene.visible, locked: scene.locked };
      let meta = metadata(privateData(scene, LAYER_KEY, warn));
      if ('isMask' in scene && scene.isMask) { warn('mask-node-omitted'); return; }
      if ('blendMode' in scene && !['NORMAL', 'PASS_THROUGH'].includes(scene.blendMode)) warn('blend-unmapped');
      if ('effects' in scene && scene.effects.some(effect => effect.visible)) warn('effects-unmapped');
      if (scene.type === 'GROUP' || scene.type === 'FRAME' || scene.type === 'INSTANCE' || scene.type === 'COMPONENT') {
        if (scene.type !== 'GROUP') warn('container-layout-baked', scene.type);
        if ('clipsContent' in scene && scene.clipsContent) warn('nested-clip-omitted');
        if (scene.opacity !== 1) warn('group-opacity-omitted');
        if ('fills' in scene && scene.fills !== api.mixed && scene.fills.some(p => p.visible !== false)) {
          warn('nested-background-omitted');
        }
        const children: Node[] = [];
        for (const child of scene.children) {
          const converted = await visit(child, depth + 1);
          if (converted) children.push(converted);
        }
        return { ...common, kind: 'group', children, ...(meta ? { meta } : {}) };
      }
      if (scene.type !== 'RECTANGLE' && scene.type !== 'ELLIPSE' && scene.type !== 'TEXT') {
        warn('layer-omitted', scene.type);
        return;
      }
      const node: Leaf = {
        ...common,
        kind: scene.type === 'TEXT' ? 'text' : scene.type === 'ELLIPSE' ? 'ellipse' : 'rect',
        w: scene.width, h: scene.height, transform: multiply(toCanvas, scene.absoluteTransform) as Matrix,
        opacity: scene.opacity,
      };
      if (scene.type === 'TEXT') {
        const { text, nativeLists } = readText(scene, api.mixed, warn);
        node.text = text;
        if (nativeLists && meta?.paragraphRuns) {
          meta = { ...meta };
          delete meta.paragraphRuns;
          warn('paragraph-metadata-invalidated');
        }
        if (scene.strokes.length) warn('text-stroke-omitted');
      } else {
        const fill = paintStack(scene.fills, api.mixed, warn);
        if (fill && fill.type === 'SOLID') node.fill = solid(fill);
        else if (fill && fill.type === 'IMAGE' && fill.imageHash) {
          const hash = fill.imageHash;
          if (!images.has(hash)) {
            const bytes = await api.getImageByHash(hash)?.getBytesAsync();
            if (!bytes) warn('image-unavailable');
            if (bytes) {
              let asset: ReturnType<typeof raster> | undefined;
              try { asset = raster(bytes); } catch { warn('image-format-omitted', 'PNG'); }
              if (asset && !assets.has(asset.id)) {
                if (assets.size >= LIMITS.assets || (assetBytes += bytes.length) > LIMITS.assetsBytes) {
                  throw new Error('Превышен объём изображений Figma');
                }
                assets.set(asset.id, asset);
              }
              images.set(hash, asset?.id);
            } else images.set(hash, undefined);
          }
          const id = images.get(hash);
          if (id) {
            const mode = fill.scaleMode === 'FIT' ? 'FIT' : fill.scaleMode === 'CROP' && fill.imageTransform ? 'CROP' : 'FILL';
            node.image = { id, mode, ...(mode === 'CROP' ? { transform: fill.imageTransform } : {}) };
            if (fill.scaleMode === 'TILE' || fill.opacity !== undefined && fill.opacity !== 1 || fill.rotation || Object.values(fill.filters ?? {}).some(value => value !== 0)) {
              warn('image-paint-approximated');
            }
          } else warn('image-fill-omitted');
        } else if (fill) warn('fill-omitted', fill.type);
        const stroke = paintStack(scene.strokes, api.mixed, warn);
        if (stroke && stroke.type === 'SOLID' && typeof scene.strokeWeight === 'number') {
          node.stroke = { ...solid(stroke), width: scene.strokeWeight };
          if (scene.strokeAlign !== 'CENTER' || scene.dashPattern.length) warn('stroke-approximated');
        } else if (stroke) warn('stroke-omitted');
      }
      if (scene.type === 'RECTANGLE') {
        if (typeof scene.cornerRadius === 'number') node.corner = scene.cornerRadius;
        else warn('per-corner-radius-omitted');
        if (scene.cornerSmoothing) warn('corner-smoothing-omitted');
      }
      if (scene.type === 'ELLIPSE' && (scene.arcData.innerRadius || scene.arcData.endingAngle - scene.arcData.startingAngle < 2 * Math.PI - 1e-5)) {
        warn('ellipse-arc-approximated');
      }
      if (meta) node.meta = meta;
      return node;
    };
    const nodes: Node[] = [];
    for (const child of frame.children) {
      const converted = await visit(child, 0);
      if (converted) nodes.push(converted);
    }
    const warn = (code: string) => diagnostics.push({ code, node: frame.id });
    const fill = paintStack(frame.fills, api.mixed, warn);
    if (fill && fill.type !== 'SOLID') warn('background-omitted');
    if (!frame.clipsContent) warn('root-clipping-added-on-import');
    if (frame.layoutMode !== 'NONE') warn('root-auto-layout-baked');
    const slide: Slide = {
      id: frame.id, name: frame.name.slice(0, 200), width: frame.width, height: frame.height, nodes,
      ...(fill?.type === 'SOLID' ? { background: solid(fill) } : {}),
    };
    documentList.push({
      id: frame.id, name: slide.name, kind: privateData(frame, FRAME_KEY, warn) === 'template' ? 'template' : 'card', slides: [slide],
    });
  }
  return validatePacket({
    format: FORMAT, version: VERSION, producer: 'figma', documents: documentList, assets: [...assets.values()], diagnostics,
  }).packet;
}
