import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { controller } from '../src/controller.ts';
import { decodeRaster } from '../src/raster.ts';
import { CHUNK, MAX_BYTES, Transfer, command, event, nextChunk, sha256Hex, type CommandBody, type Event } from '../src/protocol.ts';
import { mockHost } from './host.mjs';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL('../dist/fixtures/' + name + '.kartofx', import.meta.url)));
const png = new Uint8Array(readFileSync(new URL('../../../tests/fixtures/sample.png', import.meta.url)));
const session = 'a'.repeat(32);

function harness(dev = true) {
  const events: Event[] = [];
  const host = mockHost({ imageBytes: png, send: message => { assert.ok(event(message), message.kind); events.push(message); } });
  const handle = controller(host.api as unknown as PluginAPI, dev);
  handle({ kind: 'hello', v: 1, session, seq: 0, request: 0 });
  assert.equal(events.at(-1)?.kind, 'welcome');
  let req = 0, seq = 0;
  function send(body: CommandBody, options = {}) {
    handle({ ...body, v: 1, session, request: req, seq: seq++, ...options });
  }
  function open(body: CommandBody) {
    req++;
    seq = 0;
    send(body);
  }
  async function wait<K extends Event['kind']>(kind: K, matchEvent: (e: Extract<Event, { kind: K }>) => boolean = () => true) {
    for (let attempts = 0; attempts < 3000; attempts++) {
      const match = events.findLast(item => item.kind === kind && item.request === req && matchEvent(item as Extract<Event, { kind: K }>));
      if (match) return match as Extract<Event, { kind: K }>;
      if (kind !== 'error') {
        const failed = events.findLast(item => item.kind === 'error' && item.request === req);
        if (failed?.kind === 'error') assert.fail(JSON.stringify(failed.diagnostics));
      }
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    assert.fail('event ' + kind + ' missing for ' + req);
  }
  function upload(bytes: Uint8Array, action: 'import' | 'probe' = 'import') {
    open({ action, kind: 'start', size: bytes.length, sha: sha256Hex(bytes) });
    for (let offset = 0; offset < bytes.length; offset += CHUNK) send({ kind: 'chunk', offset, bytes: nextChunk(bytes, offset) });
    send({ kind: 'finish' });
  }
  async function download() {
    const offer = await wait('download');
    const transfer = new Transfer(offer.size, offer.sha);
    for (let offset = 0; offset < offer.size; offset += CHUNK) {
      send({ kind: 'pull', offset });
      const reply = events.at(-1);
      assert.ok(reply?.kind === 'data');
      transfer.append(reply.offset, reply.bytes);
    }
    const bytes = transfer.finish();
    send({ kind: 'received', sha: offer.sha });
    await wait('done');
    return bytes;
  }
  const close = () => host.emit('close');
  return { ...host, send, open, wait, upload, download, events, close };
}

test('strict DTOs reject unknown fields, oversized bytes, non-binary data and aliased backing allocations', () => {
  const valid = { v: 1, request: 1, seq: 1, session, kind: 'chunk', offset: 0, bytes: new Uint8Array(CHUNK) };
  assert.ok(command(valid));
  for (const bad of [{ unexpected: 0 }, { v: 2 }, { offset: -1 }, { seq: 1.1 }, { session: 'other' },
    { bytes: new Uint8Array(CHUNK + 1) }, { bytes: [1, 2] }, { bytes: new Uint8Array(CHUNK * 2).subarray(0, CHUNK) }]) {
    assert.equal(command({ ...valid, ...bad }), false);
  }
  assert.throws(() => new Transfer(MAX_BYTES + 1, ''), { code: 'transport.size' });
  const transfer = new Transfer(2, '0'.repeat(64));
  assert.throws(() => transfer.finish(), { code: 'transport.incomplete' });
  assert.throws(() => transfer.append(1, Uint8Array.of(1, 2)), { code: 'transport.sequence' });
  transfer.append(0, Uint8Array.of(0, 1));
  assert.throws(() => transfer.finish(), { code: 'transport.hash' });
});

test('accepts valid PNG/JPEG and rejects valid envelopes with broken raster entropy or EXIF', () => {
  for (const asset of decodeExchange(fixture('png-jpeg')).value.assets) decodeRaster(asset);
  for (const [name, code] of [['bad-idat', 'image.pixels'], ['bad-entropy', 'image.pixels'], ['exif-orientation-6', 'image.exif']]) {
    const [asset] = decodeExchange(fixture(name)).value.assets;
    assert.throws(() => decodeRaster(asset), { code }, name);
  }
});

test('the installed sandbox IIFE boots with no DOM, Node, TextDecoder, Buffer, crypto or module loaders', () => {
  const js = readFileSync(new URL('../dist/main.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /\brequire\(["'](?:node:|fs|buffer|path)/);
  assert.doesNotMatch(js, /\beval\(|\bnew Function\(/);
  const h = mockHost();
  const context = vm.createContext({ figma: h.api, __html__: '', setTimeout, clearTimeout });
  vm.runInContext(js, context);
  assert.equal(typeof (h.api.ui as unknown as PluginUIAPI).onmessage, 'function');
  assert.equal(h.stats.creates, 0);
});

test('full import, live read-only export and PNG, affine, UTF-16 runs, order and resource dedup', async t => {
  const h = harness();
  t.after(h.close);
  const sentinel = h.sentinel();
  h.upload(fixture('desktop'));
  const r = await h.wait('review');
  assert.equal(h.stats.creates, 0);
  assert.equal(h.stats.imageCalls, 1);
  assert.equal(r.summary.nodes, 8);
  assert.equal(r.missing.length, 0);
  assert.ok(r.diagnostics.some(d => d.code === 'projection.clip-hint'));
  h.send({ kind: 'apply', fault: '', revision: r.revision, acceptWarnings: true });
  assert.equal((await h.wait('done')).count, 1);
  const frame = h.api.currentPage.children[1];
  assert.deepEqual(frame.children.map(n => n.name), ['Подложка', 'Основная группа']);
  const group = frame.children[1];
  assert.deepEqual(group.children.map(n => n.type), ['ELLIPSE', 'RECTANGLE', 'TEXT', 'GROUP']);
  assert.ok(group.children[3].children[1].relativeTransform[0][0] < 0);
  assert.equal(group.children[2].runs.length, 5);
  assert.equal(h.stats.commits, 1);
  assert.ok(!sentinel.removed);
  h.select([frame]);
  const imageHash = group.children[1].fills[0].imageHash;
  group.children[0].fills[0].color = { r: 0, g: 1, b: 0 };
  h.open({ kind: 'export', format: 'kartofx' });
  const packageBytes = await h.download();
  const { value, usage } = decodeExchange(packageBytes);
  assert.equal(usage.nodes, 8);
  assert.equal(value.documents[0].slides[0].nodes[1].children[0].fill.color, '#00ff00');
  assert.equal(value.assets.length, 1);
  assert.equal(group.children[1].fills[0].imageHash, imageHash);
  assert.equal(h.stats.commits, 1);
  assert.equal(h.stats.removes.length, 0);
  assert.deepEqual(h.api.currentPage.selection, [frame]);
  h.open({ kind: 'export', format: 'png' });
  assert.deepEqual(await h.download(), png);
});

test('all four F1b reference packages plan and import with a distinct native commit per operation', async t => {
  const h = harness();
  t.after(h.close);
  for (const name of ['desktop', 'minimal', 'series', 'native']) {
    const bytes = fixture(name);
    h.upload(bytes);
    const review = await h.wait('review');
    let revision = review.revision;
    if (review.missing.length) {
      h.send({ kind: 'map', mappings: review.missing.map(({ face }) => ({ from: face, to: { family: 'Inter', style: 'Regular' } })) });
      revision = (await h.wait('review', e => e.revision > revision)).revision;
    }
    h.send({ kind: 'apply', fault: '', revision, acceptWarnings: true });
    assert.equal((await h.wait('done')).count, decodeExchange(bytes).usage.slides, name);
  }
  assert.equal(h.stats.commits, 4);
});

test('font mapping distinguishes each style and caches each face; stale revision cannot commit', async t => {
  const h = harness();
  t.after(h.close);
  h.upload(fixture('missing-font'));
  const r = await h.wait('review');
  assert.deepEqual(r.missing.map(i => i.face.style), ['Bold', 'Italic']);
  assert.deepEqual(r.missing.map(i => i.reason), ['family', 'family']);
  const mappings = r.missing.map(({ face }) => ({ from: face, to: { family: 'Inter', style: face.style } }));
  h.send({ kind: 'map', mappings });
  const result = await h.wait('review', e => e.revision > r.revision);
  assert.equal(result.revision, 2);
  assert.equal(result.missing.length, 0);
  assert.equal(h.stats.fontsLists, 1);
  assert.deepEqual(h.stats.loads.map(i => i.style), ['Regular', 'Bold', 'Italic']);
  h.send({ kind: 'apply', revision: 1, fault: '', acceptWarnings: true });
  assert.equal((await h.wait('error')).diagnostics[0].code, 'operation.stage');
  assert.equal(h.stats.creates, 0);
});

test('host rejects invalid packets before SceneNodes and blocks unmatched Figma image dimensions', async t => {
  const h = harness();
  t.after(h.close);
  for (const [name, expected] of [['invalid-crc', 'zip.crc'], ['bad-idat', 'image.pixels'], ['bad-entropy', 'image.pixels'],
    ['exif-orientation-6', 'image.exif'], ['repeat-png-100', 'limit.exceeded']]) {
    h.upload(fixture(name));
    const message = await h.wait('error');
    assert.equal(message.diagnostics[0].code, expected, JSON.stringify(message.diagnostics));
    assert.equal(h.stats.creates, 0);
    assert.equal(h.stats.imageCalls, 0);
  }
  h.faults.imageSize = 1;
  h.upload(fixture('png-jpeg'));
  assert.equal((await h.wait('error')).diagnostics[0].code, 'image.host-dimensions');
  assert.equal(h.stats.creates, 0);
});

test('owned rollback for create, append, group, commit and host error; failure recovery and later success', async t => {
  const h = harness();
  t.after(h.close);
  const sentinel = h.sentinel();
  for (const fault of ['first', 'append', 'group', 'commit', ''] as const) {
    h.faults.undo = !fault;
    h.upload(fixture('desktop'));
    const r = await h.wait('review');
    h.send({ kind: 'apply', revision: r.revision, fault, acceptWarnings: true });
    const error = await h.wait('error');
    assert.ok(error.diagnostics.some(d => d.code === 'rollback.complete'));
    assert.equal(h.stats.commits, 0);
    assert.deepEqual(h.api.currentPage.children, [sentinel]);
    assert.ok(!h.stats.removes.includes(sentinel.id));
  }
  h.faults.undo = false;
  h.upload(fixture('10-layers'));
  const r = await h.wait('review');
  h.send({ kind: 'apply', revision: r.revision, fault: '', acceptWarnings: true });
  h.send({ kind: 'apply', revision: r.revision, fault: '', acceptWarnings: true });
  assert.equal((await h.wait('done')).count, 1);
  assert.equal(h.stats.commits, 1);
  assert.equal(h.api.currentPage.children.length, 2);
});

test('reports unresolved rollback IDs and rejects distorted host geometry', async t => {
  const h = harness();
  t.after(h.close);
  const sentinel = h.sentinel();
  h.faults.remove = node => node.id !== sentinel.id;
  h.upload(fixture('10-layers'));
  let r = await h.wait('review');
  h.send({ kind: 'apply', revision: r.revision, fault: 'first', acceptWarnings: true });
  let e = await h.wait('error');
  assert.equal(e.diagnostics[1].code, 'rollback.remaining');
  assert.equal(e.diagnostics[1].path, h.api.currentPage.children[1].id);
  h.faults.remove = undefined;
  h.faults.transform = true;
  h.upload(fixture('10-layers'));
  r = await h.wait('review');
  h.send({ kind: 'apply', revision: r.revision, fault: '', acceptWarnings: true });
  e = await h.wait('error');
  assert.equal(e.diagnostics[0].code, 'projection.host-transform');
  assert.equal(h.stats.commits, 0);
  assert.ok(!sentinel.removed);
});

test('cancellation, stale sessions and replies, a gap, page/selection change, close and retry', async t => {
  const h = harness();
  t.after(h.close);
  const bytes = fixture('minimal');
  h.open({ kind: 'start', action: 'import', size: bytes.length, sha: sha256Hex(bytes) });
  h.send({ kind: 'chunk', offset: 0, bytes }, { session: 'f'.repeat(32), seq: 1 });
  h.send({ kind: 'finish' }, { seq: 2 });
  assert.equal((await h.wait('error')).diagnostics[0].code, 'transport.sequence');
  h.upload(bytes);
  const review = await h.wait('review');
  h.changePage();
  assert.equal((await h.wait('error')).diagnostics[0].code, 'operation.context');
  h.send({ kind: 'apply', revision: review.revision, fault: '', acceptWarnings: true });
  assert.equal(h.stats.creates, 0);
  h.upload(bytes);
  await h.wait('review');
  h.select([h.sentinel()]);
  assert.equal((await h.wait('error')).diagnostics[0].code, 'operation.context');
  h.upload(fixture('repeat-png-20'));
  h.send({ kind: 'cancel' });
  assert.equal((await h.wait('error')).diagnostics[0].code, 'operation.cancelled');
  assert.equal(h.stats.creates, 0);
  h.upload(bytes);
  const next = await h.wait('review');
  h.send({ kind: 'apply', revision: next.revision, fault: '', acceptWarnings: true });
  await h.wait('done');
  h.upload(fixture('png-jpeg'));
  h.close();
  assert.equal(h.stats.commits, 1);
});

test('data probe echoes every byte and dev paths are gated in no-QA mode', async t => {
  const h = harness();
  const normal = harness(false);
  t.after(() => { h.close(); normal.close(); });
  const bytes = new Uint8Array(1024 ** 2).map((_, i) => i % 251);
  h.upload(bytes, 'probe');
  assert.deepEqual(await h.download(), bytes);
  assert.equal(h.stats.creates, 0);
  normal.open({ kind: 'start', action: 'probe', size: bytes.length, sha: sha256Hex(bytes) });
  assert.equal((await normal.wait('error')).diagnostics[0].code, 'dev.probe');
  normal.upload(fixture('10-layers'));
  const r = await normal.wait('review');
  normal.send({ kind: 'apply', revision: r.revision, fault: 'first', acceptWarnings: true });
  assert.equal((await normal.wait('error')).diagnostics[0].code, 'operation.stage');
  assert.equal(normal.stats.creates, 0);
});
