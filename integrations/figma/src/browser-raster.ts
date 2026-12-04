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
