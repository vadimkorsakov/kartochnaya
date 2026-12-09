import { readFile } from 'node:fs/promises';
import { encodeKartochnayaSnapshotWithImages } from '../../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeRaster } from '../../src/exchange/raster-pixels.mjs';
import { inspectImage } from '../../src/exchange/images.mjs';
import { EXCHANGE_LIMITS } from '../../src/exchange/index.mjs';
import { mockHost } from '../../integrations/figma/test/host.mjs';
import { applyImport } from '../../integrations/figma/src/import.ts';
import { planImport } from '../../integrations/figma/src/preflight.ts';
import { exportPackage } from '../../integrations/figma/src/export.ts';
import { exchangeFontKey, planKartochnayaImport, stageKartochnayaDocuments } from '../../src/exchange/adapters/kartochnaya-import.mjs';

const shape = (id, properties) => ({
  id, name: id, type: 'rect', x: 100, y: 120, w: 360, h: 270, opacity: 100, rotation: 0,
  visible: true, fillType: 'solid', fillOpacity: 100, fill: '#efe8f7', strokeWidth: 0,
  ...properties,
});
const picture = await readFile(new URL('../../integrations/figma/test/photos/baseline.jpg', import.meta.url));
const photo = 'data:image/jpeg;base64,' + picture.toString('base64');
const independent = Array.from({ length: 20 }, (_, i) => {
  // Same size and JPEG samples, with a different APP COM payload per board.
  // This isolates decoded-resource sharing from photo geometry and color.
  const comment = Buffer.from([255, 254, 0, 3, i]);
  return 'data:image/jpeg;base64,' + Buffer.concat([picture.subarray(0, 2), comment, picture.subarray(2)]).toString('base64');
});
const back = Array.from({ length: 7 }, (_, i) => shape('ellipse-' + i, {
  type: 'circle', x: 110 + (i % 3) * 425, y: 50 + i * 207, w: 760 - i * 28, h: 618,
  fill: ['#bf053b', '#a548c7', '#7756ee', '#1b75ec', '#1b9bca', '#8870aa', '#804938'][i],
  groupId: 'lights', opacity: 65, effects: [{ id: 'blur-' + i, type: 'layerBlur', radius: 50 + 13 * i }],
}));
const foreground = [
  shape('photo', { x: 800, y: 515, w: 920, h: 855, fillType: 'image', imageFit: 'fill', imageSrc: photo, cropZoom: 1.25, groupId: 'subject' }),
  shape('shape', { x: 180, y: 1550, fillType: 'gradient', fill: '#df6391', fill2: '#fad45a', gradientAngle: 70, groupId: 'subject' }),
  shape('title', { type: 'text', x: 170, y: 180, w: 1550, h: 310, text: 'Театральная афиша', fontFamily: 'Roboto', fontWeight: '400', fontSize: 134, lineHeight: 1.1, textColor: '#ffffff' }),
];
const groups = [{ id: 'lights', name: 'Эллипсы', visible: true, locked: false, parentId: 'subject' },
  { id: 'subject', name: 'Подложка и фото', visible: true, locked: false, parentId: null }];
const canvas = { width: 2000, height: 2000, background: '#170b29', backgroundAlpha: 100, groups, rulers: [], palette: [] };


export function posterLayers(dataUrl) {
  return { back, foreground, rasterBackdrop: shape('backdrop', {
    x: 0, y: 0, w: 2000, h: 2000, fillType: 'image', imageSrc: dataUrl,
  }) };
}

export function posterDocument(label, elements, count, photoMode = 'shared') {
  const slides = Array.from({ length: count }, (_, i) => ({
    ...canvas, id: 'canvas-' + i, elements: elements.map(layer =>
      layer.id === 'photo' && photoMode === 'independent' ? { ...structuredClone(layer), imageSrc: independent[i] } : structuredClone(layer)),
  }));
  return { ...slides[0], id: label, projectId: 'profile', title: label, hasCustomName: true,
    type: 'card', slides, activeSlideIndex: 0, createdAt: 1, updatedAt: 1 };
}

export async function mockFigmaPoster(doc, effects = true) {
  if (!effects) for (const slide of doc.slides) for (const layer of slide.elements) delete layer.effects;
  const encoded = await encodeKartochnayaSnapshotWithImages(doc, {
    allSlides: true, createdAt: '2026-12-01T00:00:00.000Z', validatePixels: decodeRaster,
  });
  if (!encoded.ok) throw Error(JSON.stringify(encoded.diagnostics));
  const faces = [{ family: 'Roboto', style: 'Regular' }];
  const host = mockHost({ imageDimensions: bytes => inspectImage(bytes, EXCHANGE_LIMITS, '/profile'), fontNames: faces });
  const signal = { aborted: false };
  const incoming = await planImport(host.api, encoded.bytes, signal, () => {});
  const checked = await incoming.fonts.check([], signal);
  if (checked.missing.length) throw Error(JSON.stringify(checked.missing));
  applyImport(host.api, incoming, '', () => true, []);
  const outgoing = await exportPackage(host.api, host.api.currentPage.children, signal,
    undefined, { series: true, name: doc.id });
  const plan = await planKartochnayaImport(outgoing.bytes, { validatePixels: decodeRaster });
  let id = 0;
  const [document] = await stageKartochnayaDocuments(plan, {
    projectId: 'profile', generateId: () => doc.id + '-layer-' + ++id,
    faces: new Map(faces.map(face => [exchangeFontKey(face), { family: face.family, weight: 400, style: 'normal' }])),
  });
  return { bytes: outgoing.bytes, document };
}

export function posterProject(document) {
  return { format: 'kartochnaya-project-v1',
    project: { id: 'profile', name: 'Профиль рендеринга', resources: [], resourceFolders: [] },
    documents: [document], fonts: [] };
}

export async function mockFigmaPosterSeries(doc, effects = true) {
  // A package can contain at most 32 effects. Use individually valid native
  // exports for longer series, then assemble their editable slides for profiling.
  const length = effects ? 4 : doc.slides.length;
  const batches = [];
  for (let start = 0; start < doc.slides.length; start += length) {
    const slides = doc.slides.slice(start, start + length);
    const id = doc.id + '-part-' + (start / length + 1);
    const batch = await mockFigmaPoster({ ...doc, ...slides[0], id, title: id, slides }, effects);
    batches.push(batch);
  }
  const slides = batches.flatMap(batch => batch.document.slides);
  const document = { ...batches[0].document, ...slides[0], id: doc.id, title: doc.title, slides };
  return { document, packages: batches.map(batch => batch.bytes) };
}
