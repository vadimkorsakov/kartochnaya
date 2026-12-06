import { readFile } from 'node:fs/promises';
import { planKartochnayaImport, stageKartochnayaDocuments } from '../../src/exchange/adapters/kartochnaya-import.mjs';
import { decodeRaster } from '../../src/exchange/raster-pixels.mjs';

const names = ['10-layers', '1000-layers', 'assets-8mib', 'assets-18mib'];
const samples = [];
for (const name of names) {
  const bytes = await readFile(new URL('../../integrations/figma/dist/fixtures/' + name + '.kartofx', import.meta.url));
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
process.stdout.write(JSON.stringify(samples, null, 2) + '\n');
