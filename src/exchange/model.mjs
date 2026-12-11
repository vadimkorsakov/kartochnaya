import { translucentShadowSource } from './contract.mjs';
import { gradientLength, GRADIENT_MIN_LENGTH } from './gradients.mjs';
import { parseVectorPath, vectorBounds, VECTOR_LIMITS } from './vector-path.mjs';
import { byteView, cap, childPath, dataArray, dataEntries, fail, hasOwn, snapshotJson, warn } from './data.mjs';
import { checkProfileUsage, EFFECT_RADIUS_LIMIT, readShape, requireProfileCapability, SHADOW_RADIUS_LIMIT } from './contract.mjs';
import { inspectImage } from './images.mjs';
import { sha256Hex } from './zip.mjs';

export function inputParts(input, context, staged = false) {
  const keys = dataEntries(input, '', context.limits.objectKeys);
  const envelope = Object.create(null);
  let documents, assets;
  for (const [key, value] of keys) {
    if (key === 'documents') documents = value;
    else if (key === 'assets') {
      if (staged) fail('value.unexpected-assets', '/assets');
      assets = value;
    }
    else envelope[key] = value;
  }
  return {
    envelope: snapshotJson(envelope, '', context),
    documents: dataArray(documents, '/documents', context.limits.documents, 'documents')
      .map((doc, index) => snapshotJson(doc, '/documents/' + index, context, 'documentBytes')),
    assets: staged ? [] : dataArray(assets, '/assets', context.limits.assets, 'assets'),
  };
}

const declarationKeys = ['id', 'codec', 'mime', 'width', 'height'];

function sameBytes(first, second) {
  return first.length === second.length && first.every((byte, index) => byte === second[index]);
}

export function readAsset(input, context, path, assets, verifiedHash) {
  const { limits } = context;
  const bytes = byteView(input.bytes, path + '/bytes', limits.assetBytes, 'assetBytes');
  if (!bytes.length) fail('value.bytes', path + '/bytes');
  const id = verifiedHash ?? sha256Hex(bytes, context.hashStats, 'asset-identity');
  const existing = assets.get(id);
  if (existing && !sameBytes(existing.bytes, bytes)) fail('image.hash-collision', path);
  const image = existing ?? { id, ...inspectImage(bytes, limits, path), bytes: bytes.slice() };
  for (const key of declarationKeys) {
    if (hasOwn(input, key) && input[key] !== image[key]) fail('image.declaration-mismatch', childPath(path, key));
  }
  if (!existing) assets.set(id, image);
  return image;
}

export function inputAssets(input, context) {
  const { limits } = context;
  const assets = new Map();
  let total = 0;
  for (const [index, raw] of input.entries()) {
    const path = '/assets/' + index;
    const asset = Object.fromEntries(dataEntries(raw, path, limits.objectKeys));
    const { bytes, ...fields } = asset;
    const view = byteView(bytes, path + '/bytes', limits.assetBytes, 'assetBytes');
    cap(total += view.length, limits.totalAssetBytes, path, 'totalAssetBytes');
    const safe = snapshotJson(fields, path, context);
    for (const key of Object.keys(safe).sort()) {
      if (!declarationKeys.includes(key)) warn(context, 'field.unknown', childPath(path, key));
    }
    readAsset({ ...safe, bytes: view }, context, path, assets);
  }
  return assets;
}

function unique(value, seen, path) {
  if (seen.has(value)) fail('graph.duplicate-id', path);
  seen.add(value);
}

function checkMatrix(matrix, path) {
  const [[a, b], [c, d]] = matrix;
  if (Math.abs(a * d - b * c) < 1e-8) fail('geometry.singular', path);
}

function splitsSurrogate(text, offset) {
  const first = text.charCodeAt(offset - 1), second = text.charCodeAt(offset);
  return first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff;
}

function checkUnderline(style, path, context) {
  if (!style.underline) return;
  requireProfileCapability(context, 'text.underline', path + '/underline');
  if (style.decoration !== 'UNDERLINE' || (!style.underline.pattern && !style.underline.color && style.underline.thickness === undefined && style.underline.offset === undefined)) {
    fail('text.underline', path + '/underline');
  }
}

function checkText(text, path, usage, context) {
  const { value, base, runs, paragraphs } = text;
  const { limits } = context;
  cap(value.length, limits.textUnitsPerLayer, path + '/value', 'textUnitsPerLayer');
  cap(usage.textUnits += value.length, limits.textUnits, path + '/value', 'textUnits');
  cap(runs.length, limits.runsPerLayer, path + '/runs', 'runsPerLayer');
  cap(usage.runs += runs.length, limits.runs, path + '/runs', 'runs');
  checkUnderline(base, path + '/base', context);
  if (context.profileMinor >= 3 && [base, ...runs].some(style => style.lineHeight === 'auto')) {
    requireProfileCapability(context, 'text.auto-line-height', path + '/base/lineHeight');
  }
  if ([base, ...runs].some(style => typeof style.lineHeight === 'object')) {
    requireProfileCapability(context, 'text.explicit-line-height', path + '/base/lineHeight');
  }
  if ([base, ...runs].some(style => style.underline?.thickness !== undefined || style.underline?.offset !== undefined)) {
    requireProfileCapability(context, 'text.underline-metrics', path + '/base/underline');
  }
  if (text.clip) requireProfileCapability(context, 'text.clip', path + '/clip');
  let previous = 0;
  for (const [index, run] of runs.entries()) {
    const { start, end } = run;
    const at = path + '/runs/' + index;
    if (start < previous || end <= start || end > value.length) fail('text.range', at);
    if (splitsSurrogate(value, start) || splitsSurrogate(value, end)) fail('text.surrogate-boundary', at);
    checkUnderline(run, at, context);
    previous = end;
  }
  if (!paragraphs) return;
  requireProfileCapability(context, 'text.lists', path + '/paragraphs');
  cap(runs.length + paragraphs.length, limits.runsPerLayer, path + '/paragraphs', 'runsPerLayer');
  cap(usage.runs += paragraphs.length, limits.runs, path + '/paragraphs', 'runs');
  if (value.includes('\r')) fail('text.paragraph-range', path + '/paragraphs');
  previous = 0;
  for (const [index, { start, end }] of paragraphs.entries()) {
    const at = path + '/paragraphs/' + index;
    if (start < previous || start >= end || end > value.length || (start > 0 && value[start - 1] !== '\n')) {
      fail('text.paragraph-range', at);
    }
    const lf = value.indexOf('\n', start);
    if ((lf === -1 ? value.length : lf) !== end) fail('text.paragraph-range', at);
    previous = end;
  }
}

function checkImage(image, path, assets, referenced, usage, limits) {
  const resource = assets.get(image.id);
  if (!resource) fail('graph.asset-missing', path + '/id');
  if ((image.mode === 'CROP') !== hasOwn(image, 'transform')) fail('image.crop-transform', path + '/transform');
  if (image.transform) checkMatrix(image.transform, path + '/transform');
  cap(++usage.imageReferences, limits.imageReferences, path, 'imageReferences');
  cap(usage.referencedAssetBytes += resource.bytes.length, limits.referencedAssetBytes, path, 'referencedAssetBytes');
  const pixels = resource.width * resource.height;
  cap(usage.referencedImagePixels += pixels, limits.referencedImagePixels, path, 'referencedImagePixels');
  if (!referenced.has(image.id)) {
    cap(usage.assetBytes += resource.bytes.length, limits.totalAssetBytes, path, 'totalAssetBytes');
    cap(usage.imagePixels += pixels, limits.totalImagePixels, path, 'totalImagePixels');
    referenced.add(image.id);
  }
}

export function checkDocuments(input, assets, context, rejectUnused) {
  const { limits } = context;
  if (!input.length) fail('graph.empty-documents', '/documents');
  cap(input.length, limits.documents, '/documents', 'documents');
  const documents = input.map((document, index) => readShape('document', document, '/documents/' + index, context));
  const usage = {
    documents: documents.length, slides: 0, nodes: 0, textUnits: 0, runs: 0,
    assets: 0, assetBytes: 0, imagePixels: 0, imageReferences: 0, referencedAssetBytes: 0, referencedImagePixels: 0,
  };
  let vectorCommands = 0, effects = 0;
  const docIds = new Set(), referenced = new Set();
  function visit(nodes, path, ids, depth) {
    for (const [index, node] of nodes.entries()) {
      const at = childPath(path, index);
      cap(++usage.nodes, limits.nodes, at, 'nodes');
      cap(depth, limits.groupDepth, at, 'groupDepth');
      unique(node.id, ids, at + '/id');
      if (node.kind === 'group') {
        visit(node.children, at + '/children', ids, depth + 1);
        continue;
      }
      checkMatrix(node.transform, at + '/transform');
      if (node.corner > Math.min(node.w, node.h) / 2) fail('geometry.corner', at + '/corner');
      if (node.quadraticCorners) {
        const [x, y] = node.quadraticCorners;
        if (!(node.corner > 0) || !(Math.min(x, y) > 0) || Math.max(x, y) !== 1 || node.image) {
          fail('geometry.vector-corners', at + '/quadraticCorners');
        }
        requireProfileCapability(context, 'shape.quadratic-corners', at + '/quadraticCorners');
      }
      if (node.kind === 'line') requireProfileCapability(context, 'shape.line', at + '/kind');
      if (node.markers) {
        requireProfileCapability(context, 'shape.line-markers', at + '/markers');
        if (node.kind !== 'line' || !node.stroke?.width || node.markers.start === 'none' && node.markers.end === 'none') {
          fail('geometry.line-head', at + '/markers');
        }
      }
      if (node.stroke) {
        const { dash, dashProfile, cap, join, width } = node.stroke;
        if (dash || cap || join === 'BEVEL') requireProfileCapability(context, 'paint.stroke-style', at + '/stroke');
        if (Boolean(dash) !== Boolean(dashProfile) || (dash === 'DOTTED' && cap !== 'ROUND') || (dash && !width)) {
          fail('stroke.dash', at + '/stroke');
        }
      }
      if (node.stroke?.join === 'ROUND') requireProfileCapability(context, 'shape.round-stroke-join', at + '/stroke/join');
      if (node.effects) {
        requireProfileCapability(context, 'effect.stack', at + '/effects');
        if (node.effect || node.effects.filter(effect => effect.kind === 'LAYER_BLUR').length > 1) fail('effect.stack', at + '/effects');
      }
      for (const [index, effect] of (node.effects ?? (node.effect ? [node.effect] : [])).entries()) {
        const path = node.effects ? at + '/effects/' + index : at + '/effect';
        requireProfileCapability(context, 'effect.basic', path);
        cap(++effects, 32, path, 'effects');
        const { kind, radius, offset, opacity, color, spread } = effect;
        if (radius > EFFECT_RADIUS_LIMIT || spread !== undefined)
          requireProfileCapability(context, 'effect.extended', path);
        if (kind !== 'LAYER_BLUR') {
          if (radius > SHADOW_RADIUS_LIMIT) fail('effect.radius', path + '/radius');
          if (spread !== undefined && kind !== 'DROP_SHADOW') fail('effect.spread', path + '/spread');
          if (!offset || opacity === undefined || !color || !node.fill || node.image || node.gradient) fail('effect.shadow', path);
          if (translucentShadowSource(node)) {
            if (kind !== 'DROP_SHADOW' || spread !== undefined) fail('effect.shadow', path);
            requireProfileCapability(context, 'effect.alpha-shadow', path);
          }
        } else if (offset || opacity !== undefined || color || spread !== undefined) fail('effect.blur', path);
      }
      if (node.gradient) {
        const path = at + '/gradient';
        requireProfileCapability(context, 'paint.gradient', path);
        if (node.fill || node.image || node.text &&
            [node.text.base, ...node.text.runs].some(style => style.fill || style.decoration !== 'NONE')) {
          fail('gradient.paint-stack', path);
        }
        if (gradientLength(node.gradient, node.w, node.h) < GRADIENT_MIN_LENGTH) fail('gradient.axis', path);
        if (node.gradient.stops.some((stop, i, stops) => i > 0 && stop.position < stops[i - 1].position)) {
          fail('gradient.order', path + '/stops');
        }
      }
      if (node.kind === 'vector') {
        const path = at + '/vector';
        requireProfileCapability(context, 'shape.vector-path', path);
        const commands = parseVectorPath(node.vector.data, path + '/data', undefined, true);
        cap(vectorCommands += commands.length, VECTOR_LIMITS.totalCommands, path, 'vectorCommands');
        const { x, y, w, h } = vectorBounds(commands);
        if (w < .01 || h < .01 || Math.max(Math.abs(x), Math.abs(y), Math.abs(w - node.w), Math.abs(h - node.h)) > .025) {
          fail('vector.bounds', path);
        }
        // Canvas synthesizes a closing edge for fill. Figma's vector networks
        // require closed regions, so require explicit closure on painted paths.
        if (node.fill || node.gradient || node.image) {
          for (let i = 1; i <= commands.length; i++) {
            if ((i === commands.length || commands[i][0] === 'M') && commands[i - 1][0] !== 'Z') {
              fail('vector.open-fill', path);
            }
          }
        }
      }
      if (node.text) checkText(node.text, at + '/text', usage, context);
      if (node.image) {
        // CROP matrices were reserved by v1.0. New writers declare the
        // capability while the common reader still accepts earlier packets.
        if (node.image.mode === 'CROP' && context.profileMinor >= 2) requireProfileCapability(context, 'image.crop', at + '/image');
        if (node.image.opacity !== undefined) requireProfileCapability(context, 'image.paint-opacity', at + '/image/opacity');
        checkImage(node.image, at + '/image', assets, referenced, usage, limits);
      }
    }
  }
  for (const [i, doc] of documents.entries()) {
    const path = '/documents/' + i;
    unique(doc.id, docIds, path + '/id');
    if (doc.kind === 'template' && doc.slides.length !== 1) fail('graph.template-slide-count', path + '/slides');
    const slideIds = new Set();
    for (const [j, slide] of doc.slides.entries()) {
      const at = path + '/slides/' + j;
      cap(++usage.slides, limits.slides, at, 'slides');
      unique(slide.id, slideIds, at + '/id');
      visit(slide.nodes, at + '/nodes', new Set(), 0);
    }
  }
  checkProfileUsage(context);
  for (const id of [...assets.keys()].sort()) {
    if (referenced.has(id)) continue;
    const path = '/assets/' + id;
    if (rejectUnused) fail('graph.asset-unused', path);
    warn(context, 'graph.asset-dropped', path);
  }
  usage.assets = referenced.size;
  return { documents, assets: [...referenced].sort().map(id => assets.get(id)), usage };
}
