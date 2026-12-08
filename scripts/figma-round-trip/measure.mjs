import { readFile } from 'node:fs/promises';
import { planKartochnayaImport, stageKartochnayaDocuments } from '../../src/exchange/adapters/kartochnaya-import.mjs';
import { decodeRaster } from '../../src/exchange/raster-pixels.mjs';
import { catalogueFixture, createdAt } from './extended-fixtures.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeExchange, encodeExchange } from '../../src/exchange/index.mjs';

const names = ['10-layers', '1000-layers', 'assets-8mib', 'assets-18mib'];
const samples = [];
let large;
for (const name of names) {
  const bytes = await readFile(new URL('../../integrations/figma/dist/fixtures/' + name + '.kartofx', import.meta.url));
  if (name === 'assets-18mib') large = bytes;
  let decoded = 0, id = 0;
  const start = performance.now();
  try {
    const plan = await planKartochnayaImport(bytes, { validatePixels(asset) { decoded++; decodeRaster(asset); } });
    const planned = performance.now();
    const documents = await stageKartochnayaDocuments(plan, { projectId: 'perf', generateId: () => 'id-' + ++id });
    samples.push({
      name, ...plan.estimate, decoded, documents: documents.length,
      storedJsonBytes: Buffer.byteLength(JSON.stringify(documents)),
      planMs: Math.round(planned - start), stageMs: Math.round(performance.now() - planned),
    });
  } catch (error) {
    if (name !== 'assets-18mib' || error.diagnostic?.detail !== 'editorStoredBytes' || decoded !== 0) throw error;
    samples.push({ name, archiveBytes: bytes.length, decoded, error: error.diagnostic, planMs: Math.round(performance.now() - start) });
  }
}
const { value } = decodeExchange(large);
const mirrored = encodeExchange({ ...value, documents: value.documents.map(doc => ({ ...doc, kind: 'card' })) }).bytes;
const startMirror = performance.now();
try {
  await planKartochnayaImport(mirrored, { validatePixels() { throw Error('Oversized card reached decode'); } });
  throw Error('Oversized mirrored card was accepted');
} catch (error) {
  if (error.diagnostic?.detail !== 'editorStoredBytes') throw error;
  samples.push({ name: 'assets-18mib-with-card-mirror', archiveBytes: mirrored.length, decoded: 0,
    error: error.diagnostic, planMs: Math.round(performance.now() - startMirror) });
}
const { elements, width, height } = catalogueFixture;
const slides = Array.from({ length: 8 }, (_, index) => ({
  id: 'performance-slide-' + index, label: 'Catalogue ' + (index + 1), width: width - index, height,
  elements: elements.map(element => ({ ...element, id: element.id + '-' + index })),
}));
const series = { ...catalogueFixture, ...slides[0], id: 'performance-series', slides, activeSlideIndex: 0 };
const encodeStarted = performance.now();
const dense = await encodeKartochnayaSnapshotWithImages(series, { createdAt, allSlides: true });
if (!dense.ok) throw Error(JSON.stringify(dense.diagnostics));
const planStarted = performance.now();
const densePlan = await planKartochnayaImport(dense.bytes);
const stageStarted = performance.now();
let denseId = 0;
const staged = await stageKartochnayaDocuments(densePlan, { projectId: 'perf', generateId: () => 'dense-' + ++denseId });
const stagedAt = performance.now();
const { value: nativeOnly } = decodeExchange(dense.bytes);
let recoveryNodes = 0, recoveryBytes = 0;
function omitRecovery(nodes) {
  for (const node of nodes) {
    if (node.extensions?.kartochnaya?.version === 2) {
      recoveryNodes++;
      recoveryBytes += Buffer.byteLength(JSON.stringify(node.extensions));
      delete node.extensions;
    }
    if (node.kind === 'group') omitRecovery(node.children);
  }
}
for (const doc of nativeOnly.documents) for (const slide of doc.slides) omitRecovery(slide.nodes);
const archiveBytesWithoutRecovery = encodeExchange(nativeOnly).bytes.length;
samples.push({
  name: 'eight-canvases-with-catalogue-contours', ...densePlan.estimate, nodes: dense.usage.nodes, slides: dense.usage.slides,
  storedJsonBytes: Buffer.byteLength(JSON.stringify(staged)), recoveryNodes, recoveryBytes, archiveBytesWithoutRecovery,
  encodeMs: Math.round(planStarted - encodeStarted), planMs: Math.round(stageStarted - planStarted),
  stageMs: Math.round(stagedAt - stageStarted),
});
process.stdout.write(JSON.stringify(samples, null, 2) + '\n');
