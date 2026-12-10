import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export async function writeInventory(directory) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name !== 'SHA256SUMS')
    .map(entry => entry.parentPath.slice(directory.pathname.length).replace(/^\//, '') + '/' + entry.name)
    .map(name => name.replace(/^\//, '')).sort();
  const hashes = [];
  for (const name of files) {
    const bytes = await readFile(new URL(name, directory));
    hashes.push(createHash('sha256').update(bytes).digest('hex') + '  ' + name);
  }
  await writeFile(new URL('SHA256SUMS', directory), hashes.join('\n') + '\n');
}
