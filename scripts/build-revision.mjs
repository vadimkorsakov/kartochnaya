import { spawnSync } from 'node:child_process';

export function buildRevision(cwd) {
  const result = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd, encoding: 'utf8' });
  const sha = result.stdout?.trim();
  return result.status === 0 && /^[a-f0-9]{40}$/.test(sha) ? sha : 'local/unknown';
}
