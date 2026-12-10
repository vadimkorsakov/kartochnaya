import { GateError, checkpoint, type Asset } from './model.ts';

export async function decodeBrowserRaster(asset: Asset, signal: AbortSignal) {
  const decode = createImageBitmap(new Blob([asset.bytes.slice()], { type: asset.mime }), { imageOrientation: 'none' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let bitmap: ImageBitmap | undefined;
  const canvas = document.createElement('canvas');
  try {
    bitmap = await Promise.race([decode, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new GateError('image.timeout')), 12_000);
    })]);
    checkpoint(signal);
    if (bitmap.width !== asset.width || bitmap.height !== asset.height) throw new GateError('image.dimensions');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new GateError('image.decoder');
    context.drawImage(bitmap, 0, 0);
    for (let y = 0; y < bitmap.height; y += 128) {
      checkpoint(signal);
      context.getImageData(0, y, bitmap.width, Math.min(128, bitmap.height - y));
    }
  } catch (error) {
    throw error instanceof GateError ? error : new GateError('image.pixels');
  } finally {
    clearTimeout(timer);
    if (bitmap) bitmap.close();
    else void decode.then(image => image.close(), () => {});
    canvas.width = canvas.height = 0;
  }
}

export async function normalizeBrowserRaster(
  asset: import('./raster-transport.ts').RasterSource, maximum: number, signal: AbortSignal,
) {
  checkpoint(signal);
  const canvas = document.createElement('canvas');
  let bitmap: ImageBitmap | VideoFrame | undefined;
  let decoder: ImageDecoder | undefined;
  try {
    if ((asset.mime === 'image/webp' || asset.mime === 'image/gif') && typeof ImageDecoder === 'function') {
      decoder = new ImageDecoder({ data: asset.bytes.slice(), type: asset.mime });
      const decoded = await decoder.decode({ frameIndex: 0, completeFramesOnly: true });
      bitmap = decoded.image;
      if (!decoder.complete || !decoded.complete || decoder.tracks.selectedTrack?.frameCount !== 1) {
        throw new GateError('image.pixels');
      }
    } else {
      bitmap = await createImageBitmap(new Blob([asset.bytes.slice()], { type: asset.mime }), {
        imageOrientation: 'from-image', colorSpaceConversion: 'default',
      });
    }
    checkpoint(signal);
    const width = 'displayWidth' in bitmap ? bitmap.displayWidth : bitmap.width;
    const height = 'displayHeight' in bitmap ? bitmap.displayHeight : bitmap.height;
    if (width !== asset.width || height !== asset.height) throw new GateError('image.host-dimensions');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: true, colorSpace: 'srgb' });
    if (!context) throw new GateError('image.decoder');
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    checkpoint(signal);
    if (!png || png.type !== 'image/png') throw new GateError('image.transcode-result');
    if (png.size > maximum) throw new GateError('export.asset-budget');
    return new Uint8Array(await png.arrayBuffer());
  } catch (error) {
    throw error instanceof GateError ? error : new GateError('image.pixels');
  } finally {
    bitmap?.close();
    decoder?.close();
    canvas.width = canvas.height = 0;
  }
}
