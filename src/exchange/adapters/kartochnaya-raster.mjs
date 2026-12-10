import { cropFields, cropTransform } from '../image-crop.mjs';
import { byteView, cap, EXCHANGE_LIMITS, fail } from '../data.mjs';
import { inspectImage } from '../images.mjs';
import { inspectWebP } from '../webp.mjs';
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

function inspectSource(bytes, mime, path) {
  const webp = bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70;
  if (webp !== (mime === 'image/webp')) fail('image.mime', path);
  if (webp) {
    const info = inspectWebP(bytes, limits, path);
    if (info?.orientation) fail('image.exif', path);
    return info;
  }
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
