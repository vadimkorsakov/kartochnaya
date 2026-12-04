import { decodeRaster } from '../../integrations/figma/src/raster.ts';
import { fail } from '../../src/exchange/data.mjs';

const timeout = 12_000;
let active;

function waitFor(task, signal, path) {
  if (signal?.aborted) fail('image.aborted', path);
  let timer, abort;
  return Promise.race([task, new Promise((_, reject) => {
    const stop = code => {
      try { fail(code, path); } catch (error) { reject(error); }
    };
    timer = setTimeout(() => stop('image.timeout'), timeout);
    abort = () => stop('image.aborted');
    signal?.addEventListener('abort', abort, { once: true });
  })]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  });
}

export async function validatePixels(asset, { signal, path }) {
  // Let file/slide changes and the cancel control run between decodes.
  await new Promise(resolve => setTimeout(resolve, 0));
  if (signal?.aborted) fail('image.aborted', path);
  try { decodeRaster(asset); }
  catch (error) { fail(error?.code ?? 'image.pixels', path); }
}

export async function transcodeWebP(asset, { signal, maximum, path }) {
  // A browser decode cannot be interrupted. Keep its slot until eventual
  // cleanup, even if its caller already timed out or changed the source.
  while (active) await waitFor(active.catch(() => {}), signal, path);
  if (signal?.aborted) fail('image.aborted', path);
  let current = true;
  const check = () => { if (!current || signal?.aborted) fail('image.aborted', path); };
  async function convert() {
    let bitmap, canvas;
    try {
      bitmap = await createImageBitmap(new Blob([asset.bytes], { type: 'image/webp' }), { imageOrientation: 'none' });
      check();
      if (bitmap.width !== asset.width || bitmap.height !== asset.height) fail('image.dimensions', path);
      canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d', { alpha: true, colorSpace: 'srgb' });
      if (!context) fail('image.decoder', path);
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      bitmap = undefined;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      check();
      if (!blob || blob.type !== 'image/png') fail('image.transcode-result', path);
      if (blob.size > maximum) fail('limit.exceeded', path, 'assetBytes');
      const buffer = await blob.arrayBuffer();
      check();
      return new Uint8Array(buffer);
    } catch (error) {
      if (error?.diagnostic) throw error;
      fail('image.pixels', path);
    } finally {
      bitmap?.close();
      if (canvas) canvas.width = canvas.height = 0;
    }
  }
  const task = convert().finally(() => { active = undefined; });
  active = task;
  try { return await waitFor(task, signal, path); }
  finally { current = false; }
}
