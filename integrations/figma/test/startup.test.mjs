import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import vm from 'node:vm';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { encodeKartochnayaSnapshot } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { createdAt } from '../../../scripts/figma-f4a/fixtures.mjs';
import { expectedParagraphs, listSource, native } from '../../../scripts/figma-f4b/fixtures.mjs';

const read = path => readFileSync(new URL(path, import.meta.url));
const hostModule = buildSync({
  entryPoints: [fileURLToPath(new URL('./host.mjs', import.meta.url))], bundle: true, write: false, format: 'cjs',
}).outputFiles[0].text;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const chunkSize = 128 * 1024;
const session = 'a'.repeat(32);

for (const [directory, qa] of [['dist', true], ['dist-no-qa', false]]) {
  test(directory + '/main.js boots and exchanges packages with no Intl', { timeout: 15_000 }, async t => {
    const messages = [], shown = [], handlers = [];
    const context = vm.createContext({ setTimeout, clearTimeout }, { codeGeneration: { strings: false, wasm: false } });
    vm.runInContext('delete globalThis.Intl; delete globalThis.WebAssembly', context);
    for (const name of ['Intl', 'window', 'document', 'navigator', 'crypto', 'TextEncoder', 'TextDecoder',
      'Buffer', 'process', 'require', 'module', 'XMLHttpRequest', 'fetch', 'AbortController', 'WebAssembly', 'Worker']) {
      assert.equal(vm.runInContext(JSON.stringify(name) + ' in globalThis', context), false, name);
    }

    // Figma delivers objects and bytes in the receiving realm. Recreate incoming
    // DTOs there so the bundle's own prototype and Uint8Array checks still run.
    const makeBytes = vm.runInContext('bytes => new Uint8Array(bytes)', context);
    const deliver = vm.runInContext(`(json, bytes) => {
      const message = JSON.parse(json);
      if (bytes) message.bytes = new Uint8Array(bytes);
      figma.ui.onmessage(message);
    }`, context);
    const png = read('../../../tests/fixtures/sample.png');
    // The Figma mock also produces arrays and objects in the receiving realm.
    const loadHost = vm.compileFunction(hostModule + '\nreturn module.exports;', ['module'], { parsingContext: context });
    const { mockHost } = loadHost({ exports: {} });
    const host = mockHost({
      imageBytes: makeBytes(png),
      fontNames: vm.runInContext("['Regular', 'Bold'].map(style => ({ family: 'Arial', style }))", context),
      send: message => messages.push(structuredClone(message)),
    });
    t.after(() => host.emit('close'));
    host.faults.scalarList = true;
    host.api.showUI = (...args) => shown.push(args);
    const on = host.api.on;
    host.api.on = (name, handler) => {
      assert.equal(typeof handler, 'function');
      handlers.push(name);
      on(name, handler);
    };
    const html = read('../' + directory + '/ui.html').toString('utf8');
    Object.assign(context, { figma: host.api, __html__: html });
    const filename = '../' + directory + '/main.js';
    const main = read(filename).toString('utf8');
    assert.doesNotMatch(main, /\brequire\(["'](?:node:|fs|buffer|path)/);
    assert.doesNotMatch(main, /\beval\(|\bnew Function\(/);
    vm.runInContext(main, context, { filename, timeout: 5_000 });
    assert.equal(shown.length, 1);
    assert.equal(shown[0][0], html);
    assert.equal(typeof host.api.ui.onmessage, 'function');
    assert.deepEqual(handlers.sort(), ['close', 'currentpagechange', 'selectionchange', 'stylechange']);
    assert.equal(host.stats.creates, 0);

    let request = 0, seq = 0;
    function send(kind, fields = {}, bytes) {
      deliver(JSON.stringify({ kind, v: 1, session, request, seq: seq++, ...fields }), bytes);
    }
    function open(kind, fields) {
      request++;
      seq = 0;
      send(kind, fields);
    }
    async function waitFor(kind) {
      for (let attempt = 0; attempt < 1000; attempt++) {
        const failure = messages.find(message => message.request === request && message.kind === 'error');
        if (kind !== 'error') assert.equal(failure, undefined, JSON.stringify(failure?.diagnostics));
        const match = messages.find(message => message.request === request && message.kind === kind);
        if (match) return match;
        await delay(5);
      }
      assert.fail('Missing ' + kind + ' for request ' + request);
    }
    async function importPackage(bytes) {
      open('start', { action: 'import', size: bytes.length, sha: hash(bytes) });
      assert.equal(messages.at(-1).kind, 'ack');
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const chunk = bytes.subarray(offset, offset + chunkSize);
        send('chunk', { offset }, chunk);
        assert.equal(messages.at(-1).kind, 'ack');
        assert.equal(messages.at(-1).offset, offset + chunk.length);
      }
      send('finish');
      const { revision, missing } = await waitFor('review');
      assert.deepEqual(missing, []);
      send('apply', { revision, acceptWarnings: true, fault: '' });
      assert.equal((await waitFor('done')).count, 1);
      return host.api.currentPage.children.at(-1);
    }
    async function exportFile(frame, format) {
      host.select([frame]);
      assert.equal(messages.at(-1).kind, 'context');
      open('export', { format });
      const offer = await waitFor('download');
      assert.equal(offer.format, format);
      const bytes = new Uint8Array(offer.size);
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        send('pull', { offset });
        const reply = messages.at(-1);
        assert.equal(reply.kind, 'data');
        assert.equal(reply.offset, offset);
        bytes.set(reply.bytes, offset);
      }
      assert.equal(hash(bytes), offer.sha);
      send('received', { sha: offer.sha });
      assert.equal((await waitFor('done')).count, 1);
      return bytes;
    }

    const build = JSON.parse(read('../' + directory + '/build.json'));
    assert.equal(read('../' + directory + '/HEAD.txt').toString().trim(), build.sha);
    assert.ok(html.includes(build.signature));
    send('hello', { build: { ...build, signature: 'f'.repeat(64) } });
    assert.equal(messages.at(-1).kind, 'build-mismatch');
    assert.deepEqual(messages.at(-1).build, build);
    open('start', { action: 'import', size: 2, sha: 'a'.repeat(64) });
    assert.equal(messages.length, 1);
    assert.equal(host.stats.creates, 0);
    request = seq = 0;
    send('hello', { build });
    assert.deepEqual(messages.at(-1), { kind: 'welcome', build, dev: qa, frames: [], v: 1, session, request: 0, seq: 0 });
    const fixture = encodeKartochnayaSnapshot(native, { createdAt });
    assert.equal(fixture.ok, true, JSON.stringify(fixture.diagnostics));
    const frame = await importPackage(fixture.bytes);
    const [layer] = frame.children;
    assert.equal(layer.type, 'TEXT');
    assert.equal(layer.characters, listSource);
    assert.deepEqual(structuredClone(layer.listRanges).filter(range => range.listOptions.type !== 'NONE').map(range =>
      ({ start: range.start, end: range.end, list: range.listOptions.type })), expectedParagraphs);
    const output = decodeExchange(await exportFile(frame, 'kartofx')).value.documents[0].slides[0].nodes[0].text;
    assert.equal(output.value, listSource);
    assert.deepEqual(output.paragraphs, expectedParagraphs);
    assert.equal(output.runs.find(run => run.font.style === 'Bold').start, listSource.indexOf('Маркер'));
    assert.deepEqual(await exportFile(frame, 'png'), new Uint8Array(png));

    host.select([layer]);
    open('inspect');
    if (qa) {
      const { report } = await waitFor('inspection');
      assert.equal(JSON.parse(report).utf16Units, listSource.length);
    } else {
      assert.equal((await waitFor('error')).diagnostics[0].code, 'dev.disabled');
    }

    host.select([layer]);
    open('inspect-layer');
    if (qa) {
      const { report } = await waitFor('layer-inspection');
      const parsed = JSON.parse(report);
      assert.equal(parsed.schema, 'kartochnaya-layer-diagnostic/v1');
      assert.equal(parsed.node.type, 'TEXT');
    } else {
      assert.doesNotMatch(html, /id="inspect-layer"|id="layer-report"/);
      assert.doesNotMatch(main, /qa-layer\.ts|dev\.layer-selection|kartochnaya-layer-diagnostic/);
      assert.ok(messages.every(message => message.request !== request));
    }

    const benchmarkSize = 1024 ** 2;
    open('sha-benchmark', { size: benchmarkSize });
    if (qa) {
      const { report } = await waitFor('sha-benchmark-result');
      assert.match(report, /66d1eaa2ad16db81f230a6bdb3eb2e11743254d61354fe2648412d77bf51b7e0/);
      assert.match(report, /Web Crypto=absent \| WebAssembly=undefined \| Worker=undefined/);
      assert.match(report, /fast-sha256 1.3.0/);
      assert.match(report, /@noble\/hashes 2.0.1/);
      assert.doesNotMatch(report, /asmcrypto\.js/);
      assert.equal(messages.filter(message => message.request === request && message.kind === 'sha-benchmark-progress').length, 7);
    } else {
      assert.doesNotMatch(html, /id="sha-benchmark"/);
      assert.doesNotMatch(main, /asmcrypto\.js|\/qa-sha\.ts/);
      assert.ok(messages.every(message => message.request !== request));
    }

    const raster = read('../dist/fixtures/png-jpeg.kartofx');
    const before = decodeExchange(raster).manifest;
    const hashCounts = event => Object.fromEntries(event.hashes?.map(({ purpose, calls }) => [purpose, calls]) ?? []);
    const rasterFrame = await importPackage(raster);
    assert.equal(host.stats.imageCalls, 2);
    assert.deepEqual(hashCounts(await waitFor('done')), qa ? { 'transport-receive': 1, 'zip-document': 1, 'zip-asset': 2 } : {});
    const result = await exportFile(rasterFrame, 'kartofx');
    const { manifest, value } = decodeExchange(result);
    assert.deepEqual(value.assets.map(asset => asset.mime).sort(), ['image/jpeg', 'image/png']);
    assert.deepEqual(manifest.assets, before.assets);
    assert.deepEqual(hashCounts(await waitFor('done')), qa ? {
      'asset-identity': 2, 'encode-document': 1, 'zip-document': 1, 'zip-asset': 2, 'transport-send': 1,
    } : {});
  });
}
