import { cropFields, cropTransform } from '../image-crop.mjs';
import { byteView, cap, EXCHANGE_LIMITS, fail } from '../data.mjs';
import { inspectImage } from '../images.mjs';
import { sha256Hex } from '../zip.mjs';
import { FIGMA_EXCHANGE_LIMITS } from './figma-profile.mjs';

const limits = { ...EXCHANGE_LIMITS, ...FIGMA_EXCHANGE_LIMITS };
const types = ['image/png', 'image/jpeg', 'image/webp'];
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const digits = new Int16Array(128).fill(-1);
for (let i = 0; i < alphabet.length; i++) digits[alphabet.charCodeAt(i)] = i;

function dataUrl(source, path, remaining) {
  const mime = typeof source === 'string' && types.find(type => source.startsWith('data:' + type + ';base64,'));
  if (!mime) fail('image.data-url', path);
  const start = 13 + mime.length;
  const length = source.length - start;
  if (!length || length % 4) fail('image.base64', path);
  const padding = source.endsWith('==') ? 2 : source.endsWith('=') ? 1 : 0;
  const size = length / 4 * 3 - padding;
  cap(size, limits.assetBytes, path, 'assetBytes');
  cap(size, remaining, path, 'totalAssetBytes');
  const bytes = new Uint8Array(size);
  let bits = 0, pending = 0, out = 0;
  for (let i = start; i < source.length - padding; i++) {
    const digit = digits[source.charCodeAt(i)];
    if (digit === undefined || digit < 0) fail('image.base64', path);
    bits = (bits << 6) | digit;
    pending += 6;
    if (pending >= 8) {
      pending -= 8;
      bytes[out++] = bits >>> pending;
    }
  }
  if (out !== size || (bits & ((1 << pending) - 1))) fail('image.base64', path);
  return { mime, bytes };
}

function inspectWebP(bytes, path) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = at => view.getUint32(at);
  const bad = () => fail('image.webp-structure', path);
  if (bytes.length < 20 || tag(0) !== 0x52494646 || tag(8) !== 0x57454250 ||
      view.getUint32(4, true) !== bytes.length - 8) bad();
  let width, height, canvasWidth, canvasHeight, alpha = false, alphaChunk = false, extended = false, frames = 0;
  let expectsColorProfile = false, hasColorProfile = false;
  for (let at = 12, sections = 0; at < bytes.length;) {
    cap(++sections, limits.imageSections, path, 'imageSections');
    if (at + 8 > bytes.length) bad();
    const type = tag(at), size = view.getUint32(at + 4, true);
    const start = at + 8, end = start + size, next = end + (size & 1);
    if (next > bytes.length || (size & 1 && bytes[end] !== 0)) bad();
    if (type === 0x414e494d || type === 0x414e4d46) fail('image.webp-animation', path);
    if (frames) bad();
    switch (type) {
      case 0x56503858: { // VP8X
        if (at !== 12 || size !== 10) bad();
        const flags = bytes[start];
        if (flags & 2) fail('image.webp-animation', path);
        if (flags & ~(0x10 | 0x20) || bytes[start + 1] || bytes[start + 2] || bytes[start + 3]) fail('image.webp-profile', path);
        alpha = Boolean(flags & 16);
        expectsColorProfile = Boolean(flags & 0x20);
        canvasWidth = 1 + (view.getUint32(start + 3, true) >>> 8);
        canvasHeight = 1 + (view.getUint32(start + 6, true) >>> 8);
        extended = true;
        break;
      }
      case 0x49434350: // ICCP
        // Chromium's Canvas WebP encoder embeds an sRGB profile. The browser
        // uses it while decoding, then the adapter emits PNG pixels in sRGB.
        if (!expectsColorProfile || hasColorProfile || alphaChunk || size < 132 ||
            view.getUint32(start) !== size || tag(start + 36) !== 0x61637370) fail('image.webp-profile', path);
        hasColorProfile = true;
        break;
      case 0x414c5048: // ALPH
        if (!extended || !alpha || alphaChunk || size < 2 || (bytes[start] & 0xc3) > 1 || (bytes[start] & 0x30) > 0x10) bad();
        alphaChunk = true;
        break;
      case 0x56503820: // VP8 lossy key frame
        if (size < 11 || bytes[start] & 1 || bytes[start + 3] !== 0x9d ||
            bytes[start + 4] !== 1 || bytes[start + 5] !== 0x2a || alpha !== alphaChunk) bad();
        width = view.getUint16(start + 6, true);
        height = view.getUint16(start + 8, true);
        const frameTag = bytes[start] | bytes[start + 1] << 8 | bytes[start + 2] << 16;
        const partition = frameTag >>> 5;
        if ((width & 0xc000) || (height & 0xc000) || (frameTag & 0x0e) > 6 ||
            !(frameTag & 0x10) || !partition || partition > size - 10) bad();
        frames++;
        break;
      case 0x5650384c: { // VP8L lossless frame
        if (size < 6 || bytes[start] !== 0x2f || alphaChunk) bad();
        const fields = view.getUint32(start + 1, true);
        if (fields >>> 29 || (extended && alpha !== Boolean(fields & 0x10000000))) bad();
        width = 1 + (fields & 0x3fff);
        height = 1 + ((fields >>> 14) & 0x3fff);
        frames++;
        break;
      }
      default:
        fail('image.webp-profile', path);
    }
    at = next;
  }
  if (!width || !height || frames !== 1 || hasColorProfile !== expectsColorProfile ||
      (extended && (width !== canvasWidth || height !== canvasHeight))) bad();
  cap(width, limits.imageDimension, path, 'imageDimension');
  cap(height, limits.imageDimension, path, 'imageDimension');
  cap(width * height, limits.imagePixels, path, 'imagePixels');
  return { width, height };
}

function inspectSource(bytes, mime, path) {
  const webp = bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70;
  if (webp !== (mime === 'image/webp')) fail('image.mime', path);
  if (webp) return inspectWebP(bytes, path);
  const info = inspectImage(bytes, limits, path);
  if (mime !== info.mime) fail('image.mime', path);
  return info;
}

function trackBudget(usage, asset, references, unique, path) {
  const pixels = asset.width * asset.height;
  if (unique) {
    cap(++usage.assets, limits.assets, path, 'assets');
    cap(usage.bytes += asset.bytes.length, limits.totalAssetBytes, path, 'totalAssetBytes');
    cap(usage.pixels += pixels, limits.totalImagePixels, path, 'totalImagePixels');
  }
  cap(usage.references += references, limits.imageReferences, path, 'imageReferences');
  cap(usage.referencedBytes += asset.bytes.length * references, limits.referencedAssetBytes, path, 'referencedAssetBytes');
  cap(usage.referencedPixels += pixels * references, limits.referencedImagePixels, path, 'referencedImagePixels');
}
const usage = () => ({ assets: 0, bytes: 0, pixels: 0, references: 0, referencedBytes: 0, referencedPixels: 0 });
const checkpoint = (signal, path) => { if (signal?.aborted) fail('image.aborted', path); };

export function projectImageLayer(layer, result, geometry, opacity, path, report, sources) {
  const raster = layer.type === 'raster';
  const key = raster ? 'rasterSrc' : 'imageSrc';
  const source = layer[key];
  const mode = raster ? 'fill' : layer.imageFit || 'fill';
  const crop = {
    mode, w: layer.w, h: layer.h, zoom: layer.cropZoom ?? 1,
    x: mode === 'fit' ? 0 : layer.cropX ?? 0, y: mode === 'fit' ? 0 : layer.cropY ?? 0,
    rotation: layer.cropRotation ?? 0, flipX: layer.cropFlipX ?? false, flipY: layer.cropFlipY ?? false,
  };
  if (!['fit', 'fill', 'crop'].includes(mode) || !raster &&
      (![crop.x, crop.y, crop.zoom, crop.rotation].every(Number.isFinite) ||
        [crop.flipX, crop.flipY].some(value => typeof value !== 'boolean'))) {
    report.error('image.transform', path + '/imageFit');
    return;
  }
  if (typeof source !== 'string' || !source.length) {
    report.error('image.missing', path + '/' + key);
    return;
  }
  const reframe = Math.max(Math.abs(geometry.dx ?? 0), Math.abs(geometry.dy ?? 0),
    Math.abs(geometry.w - layer.w), Math.abs(geometry.h - layer.h)) > 1e-8;
  const manual = !raster && (reframe || mode === 'crop' || crop.rotation !== 0 || crop.flipX || crop.flipY ||
    mode === 'fill' && (crop.zoom !== 1 || crop.x !== 0 || crop.y !== 0));
  const image = {
    id: '', mode: manual ? 'CROP' : mode.toUpperCase(),
    ...(opacity !== 1 && { opacity }),
  };
  const entry = sources.get(source) ?? { path: path + '/' + key, refs: [] };
  entry.refs.push({ image, path, ...(raster && { stretched: [layer.w, layer.h] }), ...(manual && { crop, geometry }) });
  sources.set(source, entry);
  result.image = image;
}

/** Stage selected embedded sources. Both platform callbacks are trusted local decoders. */
export async function materializeImages(sources, { validatePixels, transcodeWebP, signal }, report) {
  const pending = new Map(), input = usage(), output = usage();
  checkpoint(signal, '/assets');
  for (const [source, { path, refs }] of sources) {
    checkpoint(signal, path);
    const { bytes, mime } = dataUrl(source, path, limits.totalAssetBytes - input.bytes);
    const info = inspectSource(bytes, mime, path);
    const id = sha256Hex(bytes);
    const entry = pending.get(id);
    trackBudget(input, { bytes, ...info }, refs.length, !entry, path);
    for (const { stretched, image, crop, geometry, path: layerPath } of refs) {
      if (stretched && Math.abs(stretched[0] * info.height - stretched[1] * info.width) > 1e-6) {
        fail('image.raster-stretch', path);
      }
      if (crop) {
        image.transform = cropTransform(crop, geometry, info);
        if (!cropFields(image.transform, geometry.w, geometry.h, info)) fail('image.crop-projection', layerPath + '/imageFit');
      }
    }
    if (entry) entry.refs.push(...refs);
    else pending.set(id, { id, bytes, mime, ...info, path, refs });
  }
  const assets = new Map();
  for (const { path, refs, ...source } of pending.values()) {
    checkpoint(signal, path);
    if (typeof validatePixels !== 'function') fail('image.decoder', path);
    let asset = source;
    if (asset.mime === 'image/webp') {
      if (typeof transcodeWebP !== 'function') fail('image.decoder', path);
      const maximum = Math.min(limits.assetBytes, limits.totalAssetBytes - output.bytes,
        Math.floor((limits.referencedAssetBytes - output.referencedBytes) / refs.length));
      if (maximum < 1) fail('limit.exceeded', path, 'assetBytes');
      const bytes = byteView(await transcodeWebP(asset, { signal, maximum, path }), path, maximum, 'assetBytes');
      checkpoint(signal, path);
      const info = inspectImage(bytes, limits, path);
      if (info.codec !== 'png' || info.width !== asset.width || info.height !== asset.height) fail('image.transcode-result', path);
      asset = { ...info, id: sha256Hex(bytes), bytes };
      report.warn('image.transcoded', path, 'image/webp → image/png; sRGB canvas, metadata omitted');
    }
    const unique = !assets.has(asset.id);
    trackBudget(output, asset, refs.length, unique, path);
    if (unique) {
      await validatePixels(asset, { signal, path });
      checkpoint(signal, path);
      assets.set(asset.id, { bytes: asset.bytes, mime: asset.mime });
    }
    for (const { image } of refs) image.id = asset.id;
  }
  return [...assets.values()];
}
