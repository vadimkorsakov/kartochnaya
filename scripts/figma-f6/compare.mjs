import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG } from 'pngjs';

const [reference, desktop, target] = process.argv.slice(2);
if (!target) throw new Error('Usage: node scripts/figma-f6/compare.mjs reference.png figma-desktop.png output-dir');
const [expected, actual] = await Promise.all([reference, desktop].map(async file => PNG.sync.read(await readFile(file))));
const { width, height } = expected;
if (actual.width !== width || actual.height !== height) throw new Error('Export the entire Figma frame at 1× with the source dimensions');
const diff = new PNG({ width, height });
const overlay = new PNG({ width, height });
let changed = 0, visible = 0, alpha = 0, maxDelta = 0;
const edges = { left: width, top: height, right: -1, bottom: -1 };
for (let pixel = 0; pixel < width * height; pixel++) {
  const at = pixel * 4;
  const a = expected.data[at + 3], b = actual.data[at + 3];
  const delta = Math.max(Math.abs(a - b), ...[0, 1, 2].map(channel =>
    Math.abs(expected.data[at + channel] * a - actual.data[at + channel] * b) / 255));
  maxDelta = Math.max(maxDelta, delta);
  if (a || b) visible++;
  if (Math.abs(a - b) > 16) alpha++;
  const changedAt = delta > 16;
  if (changedAt) {
    changed++;
    const x = pixel % width, y = Math.floor(pixel / width);
    edges.left = Math.min(edges.left, x);
    edges.right = Math.max(edges.right, x);
    edges.top = Math.min(edges.top, y);
    edges.bottom = Math.max(edges.bottom, y);
  }
  diff.data.set(changedAt ? [236, 36, 82, Math.round(delta)] : [0, 0, 0, 0], at);
  for (let channel = 0; channel < 3; channel++) {
    overlay.data[at + channel] = a + b ? Math.round((expected.data[at + channel] * a + actual.data[at + channel] * b) / (a + b)) : 0;
  }
  overlay.data[at + 3] = Math.round((a + b) / 2);
}
await mkdir(target, { recursive: true });
await Promise.all([
  writeFile(join(target, 'diff.png'), PNG.sync.write(diff)),
  writeFile(join(target, 'overlay.png'), PNG.sync.write(overlay)),
  writeFile(join(target, 'pixels.json'), JSON.stringify({
    width, height, threshold: 16, changed, visible, alpha, maxDelta,
    bounds: changed ? edges : null,
    inputs: { reference, desktop },
  }, null, 2) + '\n'),
]);
