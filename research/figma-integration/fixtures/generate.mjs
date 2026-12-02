import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fromExchange, toExchange } from '../kartochnaya.mjs';
import { template, series, missingFont } from './model.mjs';

const [verb, input, output] = process.argv.slice(2);
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');
if (verb === 'decode') {
  if (!input || !output) throw new Error('decode <packet.json> <directory>');
  const packet = JSON.parse(await readFile(input, 'utf8'));
  const { documents, diagnostics } = fromExchange(packet, { projectId: 'f0-project', now: Date.now(), generateId: randomUUID });
  await mkdir(output, { recursive: true });
  for (const [i, document] of documents.entries()) {
    await save(join(output, 'document-' + (i + 1) + '.json'), { format: 'kartochnaya-v1', document });
  }
  await save(join(output, 'diagnostics.json'), diagnostics);
} else {
  const dir = verb || new URL('../dist/fixtures/', import.meta.url).pathname;
  await mkdir(dir, { recursive: true });
  await copyFile(new URL('./figma-native.f0.json', import.meta.url), join(dir, 'figma-native.f0.json'));
  await save(join(dir, 'original-kartochnaya.json'), { format: 'kartochnaya-v1', document: template });
  await save(join(dir, 'template.f0.json'), toExchange([template]));
  await save(join(dir, 'series.f0.json'), toExchange([series]));
  await save(join(dir, 'missing-font.f0.json'), toExchange([missingFont]));
  const bad = toExchange([template]);
  bad.assets[0].id = '0'.repeat(64);
  await save(join(dir, 'invalid-hash.f0.json'), bad);
}
