import { sha256Hex } from '../exchange/sha256.mjs';

const fontExtension = /\.(ttf|otf|woff2?)$/i;
const imageExtension = /\.(avif|bmp|gif|ico|jpe?g|jfif|png|svg|webp)$/i;
export const isFontFile = file => fontExtension.test(file.name);
export const isImageFile = file => file.type.startsWith('image/') || (!file.type && imageExtension.test(file.name));

export function fileDropPlan(files, zone) {
  const plan = { fonts: [], images: [], projects: [], rejected: [] };
  for (const file of files) {
    if (isFontFile(file)) plan.fonts.push(file);
    else if (/\.(json|kartofx|kartodoc|zip)$/i.test(file.name)) plan.projects.push(file);
    else if (zone === 'shape' ? /\.svg$/i.test(file.name) : zone && isImageFile(file)) plan.images.push(file);
    else plan.rejected.push(file);
  }
  return plan;
}
export async function* distinctProjectFiles(files) {
  const counts = new Map(), hashes = new Set();
  const keyOf = file => file.name.toLowerCase() + '\n' + file.size;
  for (const file of files) {
    const key = keyOf(file);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const file of files) {
    const key = keyOf(file);
    // ZIP verification owns its memory budget and reads each archive only after review can open.
    if (counts.get(key) > 1 && !/\.(zip|kartodoc)$/i.test(file.name)) {
      const digest = key + '\n' + sha256Hex(new Uint8Array(await file.arrayBuffer()));
      if (hashes.has(digest)) continue;
      hashes.add(digest);
    }
    yield file;
  }
}
