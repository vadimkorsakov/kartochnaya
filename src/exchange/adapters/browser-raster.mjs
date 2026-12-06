import { fail } from '../data.mjs';
import { decodeRaster } from '../raster-pixels.mjs';
import { inspectImage } from '../images.mjs';
import { EXCHANGE_LIMITS } from '../data.mjs';
import { FIGMA_EXCHANGE_LIMITS } from './figma-profile.mjs';

const limits = { ...EXCHANGE_LIMITS, ...FIGMA_EXCHANGE_LIMITS };

async function bitmapFor(asset, path) {
  try {
    const bitmap = await createImageBitmap(new Blob([asset.bytes], { type: asset.mime }), { imageOrientation: 'none' });
    if (bitmap.width === asset.width && bitmap.height === asset.height) return bitmap;
    bitmap.close();
    fail('image.dimensions', path);
  } catch (error) {
    if (error?.diagnostic) throw error;
    fail('image.pixels', path);
  }
}

export async function validateBrowserRaster(asset, { signal, path }) {
  await new Promise(resolve => setTimeout(resolve, 0));
  if (signal?.aborted) fail('operation.cancelled', path);
  try {
    // The encoder caller may have obtained the asset from a data URL rather than ZIP.
    inspectImage(asset.bytes, limits, path);
    decodeRaster(asset);
  } catch (error) { fail(error?.diagnostic?.code ?? 'image.pixels', path); }
  const bitmap = await bitmapFor(asset, path);
  bitmap.close();
}

export async function transcodeBrowserWebP(asset, { signal, maximum, path }) {
  if (signal?.aborted) fail('operation.cancelled', path);
  const bitmap = await bitmapFor(asset, path);
  const canvas = document.createElement('canvas');
  try {
    if (signal?.aborted) fail('operation.cancelled', path);
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { alpha: true, colorSpace: 'srgb' });
    if (!context) fail('image.decoder', path);
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png || png.type !== 'image/png') fail('image.transcode-result', path);
    if (png.size > maximum) fail('limit.exceeded', path, 'assetBytes');
    return new Uint8Array(await png.arrayBuffer());
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}
