import { remapDocumentGraph, selectCanvasGraph } from '../../src/model/canvas-graph.mjs';
import { analyzeProject } from '../../src/model/project-integrity.mjs';
import { normalizeParagraphRuns } from '../../src/model/paragraph-style.mjs';
import { normalizeRuns } from '../../src/model/rich-text.mjs';
import { normalizeTypography } from '../../src/model/text-typography.mjs';
import { resolveRichTextStyle, richTextSpans, supportsHorizontalTextLayout } from '../../src/render/rich-text-layout.mjs';
import {
  decodeBytes, FORMAT, LIMITS, normalizedColor, percent, raster, readMetadata, validatePacket, VERSION,
} from './exchange.ts';

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const numeric = (v, fallback) => typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const alpha = (v, fallback = 100) => clamp(numeric(v, fallback), 0, 100) / 100;
const solid = (color, opacity) => ({ color: normalizedColor(color), opacity: alpha(opacity) });
const weights = new Map([
  ['100', 'Thin'], ['200', 'Extra Light'], ['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'],
  ['600', 'Semi Bold'], ['700', 'Bold'], ['800', 'Extra Bold'], ['900', 'Black'],
]);

function common(e) {
  return { id: e.id, name: String(e.name || '').slice(0, 200), visible: e.visible !== false, locked: e.locked === true };
}
function transform(e) {
  const radians = (e.rotation || 0) * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const sx = e.flipX ? -1 : 1, sy = e.flipY ? -1 : 1;
  const a = cos * sx || 0, b = -sin * sy || 0, c = sin * sx || 0, d = cos * sy || 0;
  return [[a, b, e.x + (e.w - a * e.w - b * e.h) / 2], [c, d, e.y + (e.h - c * e.w - d * e.h) / 2]];
}

function textStyle(style, textCase) {
  const weight = weights.get(style.fontWeight) || style.fontWeight;
  const face = style.fontStyle === 'normal' ? weight : /^(italic|oblique)$/.test(style.fontStyle)
    ? (weight === 'Regular' ? 'Italic' : weight + ' Italic') : style.fontStyle;
  return {
    font: { family: style.fontFamily, style: face },
    size: style.fontSize, fill: solid(style.textColor, style.fillOpacity),
    letterSpacing: style.letterSpacing, lineHeight: style.lineHeight,
    decoration: style.underline ? 'UNDERLINE' : style.strikethrough ? 'STRIKETHROUGH' : 'NONE',
    textCase: textCase === 'upper' ? 'UPPER' : textCase === 'lower' ? 'LOWER' : 'ORIGINAL',
  };
}

const layerKinds = new Map([
  ['rect', 'rect'], ['circle', 'ellipse'], ['ellipse', 'ellipse'], ['image', 'rect'], ['raster', 'rect'], ['text', 'text'],
]);

function layer(e, assets, assetSources, warn) {
  const sourceType = layerKinds.get(e.type);
  if (!sourceType || e.isFxRegion) {
    warn('layer-omitted', e, e.isFxRegion ? 'effect-region' : String(e.type));
    return;
  }
  if (e.layerMaskSrc || e.clipped) warn('mask-unmapped', e);
  if (e.effects?.length || e.mobileGlow || e.mobileBackground) warn('effects-unmapped', e);
  if (e.blendMode && e.blendMode !== 'source-over') warn('blend-unmapped', e);
  const meta = { origin: e.id };
  if (e.clipBaseId) meta.clipBase = e.clipBaseId;
  if (e.pathBoundary?.sourceId) meta.boundarySource = e.pathBoundary.sourceId;
  const node = { ...common(e), kind: sourceType, w: e.w, h: e.h, transform: transform(e), opacity: alpha(e.opacity), meta };
  if (sourceType === 'text') {
    const value = String(e.text ?? '');
    if (!supportsHorizontalTextLayout(e)) warn('non-horizontal-text-approximated', e, e.textMode || 'arc');
    const base = textStyle(resolveRichTextStyle(e), e.textCase);
    const runs = richTextSpans(e).map(span => ({
      start: span.start, end: span.end, ...textStyle(span.style, span.textCase),
    }));
    node.text = {
      value, base, runs,
      align: ({ center: 'CENTER', right: 'RIGHT', justify: 'JUSTIFIED' })[e.textAlign] || 'LEFT',
      vertical: ({ middle: 'CENTER', bottom: 'BOTTOM' })[e.verticalAlign] || 'TOP',
    };
    if (e.fillType === 'none') for (const style of [base, ...runs]) delete style.fill;
    const paragraphs = normalizeParagraphRuns(value, e.paragraphRuns);
    if (paragraphs.length || e.typography || e.autoFontSize) {
      meta.text = value;
      if (paragraphs.length) meta.paragraphRuns = paragraphs;
      if (e.typography) meta.typography = normalizeTypography(e.typography);
      if (e.autoFontSize) meta.autoFontSize = true;
      warn('typography-metadata', e);
    }
    const styles = [resolveRichTextStyle(e), ...richTextSpans(e).map(span => span.style)];
    if (styles.some(s => s.baselineShift !== 'normal' || s.underlineDetails ||
        s.underline && s.strikethrough || s.strokeWidth > 0) || ['gradient', 'image'].includes(e.fillType) ||
        [e.textCase, ...(e.textRuns || []).map(run => run.style?.textCase)].some(c => c && !['original', 'upper', 'lower'].includes(c))) {
      warn('advanced-text-unmapped', e);
    }
    node.meta = readMetadata(JSON.parse(JSON.stringify(meta))) || { origin: e.id };
    if (meta.text !== undefined && node.meta.text === undefined) warn('metadata-limit', e);
    return node;
  }
  if (e.corner && sourceType === 'rect') node.corner = clamp(e.corner, 0, Math.min(e.w, e.h) / 2);
  if (e.strokeWidth > 0) {
    node.stroke = { ...solid(e.stroke, e.strokeOpacity), width: e.strokeWidth };
    if (e.strokeStyle && e.strokeStyle !== 'solid') warn('dash-approximated', e);
  }
  if (e.type === 'raster' || e.type === 'image' || e.fillType === 'image') {
    const source = e.type === 'raster' ? e.rasterSrc : e.imageSrc;
    if (typeof source !== 'string' || !source.startsWith('data:image/png;base64,')) {
      warn('image-format-omitted', e, 'PNG');
      return node;
    }
    let imageId = assetSources.get(source);
    if (!imageId) {
      const image = raster(decodeBytes(source.slice('data:image/png;base64,'.length)));
      assets.set(image.id, image);
      assetSources.set(source, image.id);
      imageId = image.id;
    }
    node.image = { id: imageId, mode: e.imageFit === 'fit' ? 'FIT' : 'FILL' };
    if (e.type !== 'raster' && (e.cropX || e.cropY || e.cropRotation || numeric(e.cropZoom, 1) !== 1 || alpha(e.fillOpacity) !== 1)) {
      warn('image-crop-approximated', e);
    }
  } else if (e.fillType !== 'none') {
    node.fill = solid(e.fill, e.fillOpacity);
    if (e.fillType === 'gradient') warn('gradient-approximated', e);
  }
  return node;
}

function tree(elements, groups, warn) {
  const byId = new Map(groups.map(g => [g.id, g]));
  if (byId.size !== groups.length) throw new Error('Повторная группа');
  const buckets = new Map([[null, []]]);
  for (const g of groups) buckets.set(g.id, []);
  // Construct children in leaf stacking order, inserting each ancestor at first occurrence.
  const visited = new Set();
  for (const item of elements) {
    const chain = [];
    let id = item.parent;
    while (id && byId.has(id)) {
      if (chain.includes(id) || chain.length >= LIMITS.depth) throw new Error('Некорректная иерархия групп');
      chain.push(id);
      id = byId.get(id).parentId;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const current = chain[i];
      if (visited.has(current)) continue;
      const group = byId.get(current);
      buckets.get(chain[i + 1] || null).push({ ...common(group), kind: 'group', children: buckets.get(current) });
      visited.add(current);
    }
    if (item.parent && !chain.length) warn('missing-group', item.node);
    buckets.get(chain[0] || null).push(item.node);
  }
  for (const g of groups) if (!visited.has(g.id)) warn('empty-group-omitted', g);
  const roots = buckets.get(null);
  const leaves = items => items.flatMap(item => item.kind === 'group' ? leaves(item.children) : [item.id]);
  if (leaves(roots).some((id, i) => id !== elements[i].node.id)) {
    warn('interleaved-groups-flattened');
    return elements.map(({ node, parent }) => {
      for (let g = byId.get(parent); g; g = byId.get(g.parentId)) {
        node.visible &&= g.visible !== false;
        node.locked ||= g.locked === true;
      }
      return node;
    });
  }
  return roots;
}

export function toExchange(documents) {
  const assets = new Map(), assetSources = new Map(), diagnostics = [];
  const warn = (code, node, detail) => diagnostics.push({
    code, ...(node ? { node: node.id } : {}), ...(detail === undefined ? {} : { detail: detail.slice(0, 500) }),
  });
  const result = documents.map(doc => {
    const integrity = analyzeProject({ id: doc.projectId || 'f0' }, [doc]);
    if (integrity.errors.length) throw new Error('Исходный документ: ' + integrity.errors[0].code);
    for (const { code, path } of integrity.warnings) warn(code, undefined, path);
    const active = Number.isInteger(doc.activeSlideIndex) && doc.activeSlideIndex >= 0 &&
      doc.activeSlideIndex < (doc.slides?.length ?? 0) ? doc.activeSlideIndex : 0;
    const slides = doc.type === 'card' && doc.slides?.length
      ? doc.slides.map((s, i) => i === active ? { ...s, ...doc, id: s.id, label: s.label } : s) : [doc];
    return {
      id: doc.id, name: String(doc.title || '').slice(0, 200), kind: doc.type === 'card' ? 'card' : 'template',
      slides: slides.map((s, i) => {
        // Reuse historical clip resolution without cloning embedded image strings for every layer.
        const lean = s.elements.map(({ id, type, groupId, clipped, clipBaseId }) =>
          ({ id, type, groupId, clipped, clipBaseId }));
        const { elements: graph, groups } = selectCanvasGraph({ elements: lean, groups: s.groups },
          lean.map(e => e.id), (s.groups || []).map(g => g.id));
        const elements = s.elements.map((e, index) => ({ ...e, clipBaseId: graph[index].clipBaseId }));
        const title = s.label || (slides.length === 1 ? doc.title : String(doc.title || '') + ' · ' + (i + 1));
        return {
          id: s.id, name: String(title || '').slice(0, 200), width: s.width, height: s.height,
          background: solid(s.background || '#ffffff', s.backgroundAlpha),
          nodes: tree(elements.flatMap(e => {
            const node = layer(e, assets, assetSources, warn);
            return node ? [{ node, parent: e.groupId }] : [];
          }), groups, warn),
        };
      }),
    };
  });
  return validatePacket({
    format: FORMAT, version: VERSION, producer: 'kartochnaya', documents: result, assets: [...assets.values()], diagnostics,
  }).packet;
}

function geometry(node, warnings) {
  const [[a, b, x], [c, d, y]] = node.transform;
  const sx = Math.hypot(a, c), sy = Math.hypot(b, d), rotation = Math.atan2(c, a);
  const w = node.w * sx, h = node.h * sy;
  if (Math.abs(a * b + c * d) > 1e-6 * sx * sy) warnings.push({ code: 'shear-approximated', node: node.id });
  if (node.kind === 'text' && (Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6)) {
    warnings.push({ code: 'scaled-text-approximated', node: node.id });
  }
  return {
    x: x + (a * node.w + b * node.h - w) / 2, y: y + (c * node.w + d * node.h - h) / 2,
    w, h, rotation: rotation * 180 / Math.PI, flipX: false, flipY: a * d - b * c < 0,
  };
}

function unstyle(style) {
  const face = style.font.style.toLowerCase();
  const upright = face.replace(/italic|oblique/g, '').replace(/[\s-]/g, '');
  return {
    fontFamily: style.font.family,
    fontWeight: [...weights].find(([, name]) => name.toLowerCase().replaceAll(' ', '') === upright)?.[0] || '400',
    fontStyle: /italic|oblique/.test(face) ? 'italic' : 'normal', fontSize: style.size,
    textColor: style.fill?.color ?? '#000000', fillOpacity: percent(style.fill?.opacity ?? 0),
    letterSpacing: style.letterSpacing, lineHeight: style.lineHeight === 'auto' ? 1.15 : style.lineHeight,
    underline: style.decoration === 'UNDERLINE', strikethrough: style.decoration === 'STRIKETHROUGH',
    textCase: ({ UPPER: 'upper', LOWER: 'lower' })[style.textCase] || 'original',
  };
}

function toSlide(slide, assets, warnings) {
  const elements = [], groups = [], origins = new Map(), pending = [];
  const walk = (nodes, parentId = null) => {
    for (const node of nodes) {
      const meta = readMetadata(node.meta);
      if (meta) origins.set(meta.origin, origins.has(meta.origin) ? null : node.id);
      if (node.kind === 'group') {
        groups.push({ ...common(node), parentId, collapsed: false });
        walk(node.children, node.id);
        continue;
      }
      const e = {
        ...common(node), ...geometry(node, warnings), groupId: parentId,
        type: node.kind === 'ellipse' ? 'circle' : node.kind,
        opacity: percent(node.opacity), fillType: node.fill ? 'solid' : 'none',
      };
      if (node.corner !== undefined) e.corner = node.corner;
      if (node.fill) Object.assign(e, { fill: node.fill.color, fillOpacity: percent(node.fill.opacity) });
      if (node.stroke) Object.assign(e, { stroke: node.stroke.color, strokeWidth: node.stroke.width, strokeOpacity: percent(node.stroke.opacity) });
      if (node.image) {
        const image = assets.get(node.image.id);
        Object.assign(e, {
          fillType: 'image', imageFit: node.image.mode === 'FIT' ? 'fit' : 'fill',
          imageSrc: 'data:' + image.mime + ';base64,' + image.data,
        });
        if (node.image.mode === 'CROP') warnings.push({ code: 'image-crop-approximated', node: node.id });
      }
      if (node.text) {
        const { value, base, runs, align, vertical } = node.text;
        Object.assign(e, unstyle(base), {
          text: value, fillType: 'solid', textMode: 'horizontal', autoFontSize: false,
          textAlign: ({ LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFIED: 'justify' })[align],
          verticalAlign: ({ TOP: 'top', CENTER: 'middle', BOTTOM: 'bottom' })[vertical],
        });
        const styleRuns = runs.map(({ start, end, ...style }) => ({ start, end, style: unstyle(style) }));
        const formatted = normalizeRuns(value, styleRuns, e);
        if (formatted.length) e.textRuns = formatted;
        if (meta?.text === value) {
          const paragraphs = normalizeParagraphRuns(value, meta.paragraphRuns);
          const typography = normalizeTypography(meta.typography);
          if (paragraphs.length) e.paragraphRuns = paragraphs;
          if (typography) e.typography = typography;
          // Restoring autofit could resize a text layer on load. The spike preserves the observed size.
          if (meta.autoFontSize) warnings.push({ code: 'autofit-disabled-on-import', node: node.id });
        } else if (meta?.text !== undefined) warnings.push({ code: 'stale-text-metadata', node: node.id });
      }
      if (meta?.boundarySource) warnings.push({ code: 'boundary-detached', node: node.id });
      if (meta?.clipBase) pending.push({ e, base: meta.clipBase, previous: elements.at(-1) });
      elements.push(e);
    }
  };
  walk(slide.nodes);
  for (const { e, base, previous } of pending) {
    const resolved = origins.get(base);
    if (resolved && resolved === previous?.id && e.groupId === previous.groupId) {
      Object.assign(e, { clipped: true, clipBaseId: resolved });
    } else warnings.push({ code: 'clip-link-detached', node: e.id });
  }
  return {
    id: slide.id, label: slide.name, width: slide.width, height: slide.height,
    background: slide.background?.color || '#ffffff', backgroundAlpha: percent(slide.background?.opacity ?? 0),
    elements, groups, rulers: [], palette: [],
  };
}

export function fromExchange(input, { projectId, now, generateId, reservedIds = [] }) {
  const { packet } = validatePacket(input);
  const assets = new Map(packet.assets.map(a => [a.id, a]));
  let inlineImageBytes = 0;
  const count = (nodes, mirror) => {
    for (const node of nodes) {
      if (node.kind === 'group') count(node.children, mirror);
      else if (node.image) inlineImageBytes += assets.get(node.image.id).data.length * mirror;
      if (inlineImageBytes > LIMITS.jsonBytes) throw new Error('Встроенные изображения превысят лимит модели');
    }
  };
  for (const doc of packet.documents) {
    doc.slides.forEach((s, i) => count(s.nodes, i === 0 && doc.kind === 'card' ? 2 : 1));
  }
  const diagnostics = packet.diagnostics.map(({ code, node, detail }) => ({
    code, ...(node ? { node } : {}), ...(detail ? { detail } : {}),
  }));
  const reserved = new Set(reservedIds);
  // Destination IDs must be disjoint across the entire import, including all inactive slides.
  const fresh = () => {
    const id = generateId();
    if (typeof id !== 'string' || !id || reserved.has(id)) throw new Error('Конфликт нового идентификатора');
    reserved.add(id);
    return id;
  };
  const documents = packet.documents.map(doc => {
    const slides = doc.slides.map(slide => toSlide(slide, assets, diagnostics));
    const local = {
      ...slides[0], id: doc.id, projectId, type: doc.kind, title: doc.name,
      createdAt: now, updatedAt: now, hasCustomName: true,
    };
    if (doc.kind === 'card') Object.assign(local, { slides, activeSlideIndex: 0 });
    return remapDocumentGraph(local, fresh);
  });
  const integrity = analyzeProject({ id: projectId }, documents);
  if (integrity.errors.length) throw new Error('Импортированный документ: ' + integrity.errors[0].code);
  return { documents, diagnostics, integrity };
}
