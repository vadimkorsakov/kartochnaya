import { readFileSync } from 'node:fs';
import { mixed } from '../figma-f4a/fixtures.mjs';

export const artifact = new URL('../../dist/figma-f5a-raster/', import.meta.url).pathname;
export const bytes = name => readFileSync(new URL('images/' + name, import.meta.url));
export const dataUrl = (blob, mime) => 'data:' + mime + ';base64,' + Buffer.from(blob).toString('base64');
const image = (name, type) => dataUrl(bytes(name), 'image/' + type);

export function photo(id, imageSrc = image('opaque.png', 'png'), fields = {}) {
  return { id, type: 'image', name: id, visible: true, x: 14, y: 12, w: 70, h: 60, fillType: 'image', imageSrc,
    imageFit: 'fill', corner: 0, ...fields };
}
export function snapshot(elements) {
  return { format: 'kartochnaya-v1', document: { id: 'raster-fixture', title: 'F5a · Фото, текст и фигуры',
    type: 'template', width: 420, height: 320, background: '#ffffff', elements, groups: [] } };
}
export function jpegWithExif(orientation) {
  const marker = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000100000000000000', 'hex');
  marker[28] = orientation;
  const jpeg = bytes('baseline.jpg');
  return Buffer.concat([jpeg.subarray(0, 2), marker, jpeg.subarray(2)]);
}

export const combined = snapshot([
  ...mixed.document.elements.slice(0, 3).map((layer, index) => index === 0 ?
    { ...layer, x: 0, y: 0, w: 220, h: 320, corner: 0 } : layer),
  photo('fit', image('alpha.png', 'png'), { x: 240, y: 16, w: 72, h: 72, imageFit: 'fit', corner: 9 }),
  photo('fill', image('alpha.png', 'png'), { x: 330, y: 16, w: 64, h: 72, rotation: 17, flipX: true, opacity: 85 }),
  photo('jpeg', image('baseline.jpg', 'jpeg'), { x: 240, y: 108, w: 140, h: 56, imageFit: 'fill' }),
  photo('webp-opaque', image('opaque.webp', 'webp'), { x: 238, y: 180, w: 75, h: 46, type: 'circle', locked: true }),
  photo('webp-alpha', image('alpha.webp', 'webp'), { x: 320, y: 180, w: 75, h: 46, imageFit: 'fit' }),
  photo('legacy-raster', undefined, { x: 270, y: 244, w: 96, h: 60, type: 'raster', fillType: 'none',
    rasterSrc: image('opaque.png', 'png'), imageSrc: 'unused-external-reference', fillOpacity: 24 }),
]);
