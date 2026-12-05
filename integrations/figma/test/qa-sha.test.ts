import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { controller } from '../src/controller.ts';
import { SHA_BENCHMARK_TIMEOUT_MS, sha256Hex } from '../src/protocol.ts';
import { runShaBenchmark, shaBenchmarkImplementations } from '../src/qa-sha.ts';
import { mockHost } from './host.mjs';

const nodeHash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const encode = (message: string) => new TextEncoder().encode(message);
const checkpoint = () => {};
const input = () => new Uint8Array(1024 ** 2);

test('QA SHA-256 agrees with standard vectors, Node and exchange on exact Uint8Array views', async t => {
  const vectors = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
  ].map(([message, sha]) => ({ bytes: encode(message), sha }));
  const sizes = [1, 7, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129,
    262_143, 262_144, 262_145, 24 * 1024 ** 2];
  for (const size of sizes) {
    const bytes = new Uint8Array(size + 9).subarray(3, size + 3);
    bytes.set(randomBytes(size));
    vectors.push({ bytes, sha: nodeHash(bytes) });
  }
  const implementations = (await shaBenchmarkImplementations()).map(({ name, measure }) => ({
    name,
    digest: async (bytes: Uint8Array<ArrayBuffer>) => (await measure(bytes, Date.now, checkpoint)).hex,
  }));
  implementations.push({
    name: 'Web Crypto',
    digest: async bytes => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex'),
  });
  for (const { name, digest } of implementations) {
    await t.test(name, async () => {
      for (const { bytes, sha } of vectors) {
        assert.equal(sha256Hex(bytes), sha);
        assert.equal(await digest(bytes), sha, String(bytes.length));
      }
      const bytes = input();
      const original = await digest(bytes);
      bytes[bytes.length - 1] = 0xff;
      const corrupted = await digest(bytes);
      assert.notEqual(corrupted, original);
      assert.equal(corrupted, nodeHash(bytes));
      bytes.fill(0);
      assert.equal(await digest(bytes), original);
    });
  }
});

test('QA benchmark fails closed on a Web Crypto mismatch after a successful self-test', async t => {
  const subtle = crypto.subtle;
  const digest = subtle.digest.bind(subtle);
  t.mock.method(subtle, 'digest', async (algorithm, bytes) =>
    bytes.byteLength === 3 ? digest(algorithm, bytes) : new ArrayBuffer(32));
  await assert.rejects(runShaBenchmark(input().length, checkpoint, checkpoint), { code: 'dev.sha256-mismatch', detail: 'Web Crypto' });
});

test('QA benchmark rejects stale sessions and invalid sizes, stops on cancel or timeout and permits retry', async t => {
  const messages = [];
  const host = mockHost({ send: message => messages.push(message) });
  const handle = controller(host.api, true);
  const session = 'a'.repeat(32);
  t.after(() => host.emit('close'));
  const send = (request: number, kind: string, fields = {}) =>
    handle({ v: 1, session, request, seq: 0, kind, ...fields });
  const size = input().length;
  send(0, 'hello');
  send(1, 'sha-benchmark', { size: size + 1 });
  send(1, 'sha-benchmark', { size, session: 'b'.repeat(32) });
  assert.deepEqual(messages.map(message => message.kind), ['welcome']);
  const wait = async (request: number, kind: string) => {
    for (let i = 0; i < 500; i++) {
      const message = messages.find(message => message.request === request && message.kind === kind);
      if (message) return message;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('Missing ' + kind + ' for request ' + request);
  };
  send(1, 'sha-benchmark', { size });
  await wait(1, 'sha-benchmark-progress');
  send(1, 'cancel', { seq: 1 });
  assert.equal((await wait(1, 'error')).diagnostics[0].code, 'operation.cancelled');
  const time = Date.now;
  const mockTime = t.mock.method(Date, 'now', time);
  send(2, 'sha-benchmark', { size });
  await wait(2, 'sha-benchmark-progress');
  mockTime.mock.mockImplementation(() => time() + SHA_BENCHMARK_TIMEOUT_MS);
  assert.equal((await wait(2, 'error')).diagnostics[0].code, 'operation.timeout');
  mockTime.mock.restore();
  send(3, 'sha-benchmark', { size });
  const { report } = await wait(3, 'sha-benchmark-result');
  assert.match(report, /SHA-256 66d1eaa2ad16db81f230a6bdb3eb2e11743254d61354fe2648412d77bf51b7e0/);
  assert.doesNotMatch(report, /NaN|Infinity/);
  assert.ok(messages.every(message => message.kind !== 'sha-benchmark-result' || message.request === 3));
  assert.equal(host.stats.creates, 0);
});
