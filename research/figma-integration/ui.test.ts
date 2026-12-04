import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const html = readFileSync(new URL('./plugin/ui.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script);

type FileInput = { size: number; text: () => Promise<string> };
type Element = {
  disabled?: boolean; hidden?: boolean; value?: string; textContent?: string;
  onclick?: () => Promise<void> | undefined; files?: FileInput[];
  href?: string; download?: string;
};

function ui() {
  const actions = ['import', 'export', 'probe', 'png'];
  const elements: Record<string, Element> = Object.fromEntries(actions.map(action => [action, {}]));
  const buttons = actions.map(action => elements[action]);
  const warnings: Element[] = [];
  const sent: { action: string; requestId: string; json?: string }[] = [];
  const downloads = new Map<string, Blob>();
  let urlIndex = 0;
  let listener: (event: { data?: unknown; source?: unknown }) => void = () => assert.fail('Message handler missing');
  let slowResponse: (() => void) | undefined;
  Object.assign(elements, {
    package: { files: [{ size: 2, text: async () => '{}' }] },
    status: {}, download: { hidden: true }, family: { value: '' }, style: { value: '' },
    warnings: { replaceChildren: () => { warnings.length = 0; }, append: (item: Element) => warnings.push(item) },
  });
  const parent = { postMessage: ({ pluginMessage }: { pluginMessage: typeof sent[number] }) => sent.push(pluginMessage) };
  runInNewContext(script!, {
    parent, crypto, Blob, Uint8Array,
    document: {
      getElementById: (id: string) => elements[id],
      querySelectorAll: () => buttons,
      createElement: () => ({}),
    },
    window: { addEventListener: (type: string, handler: typeof listener) => {
      assert.equal(type, 'message');
      listener = handler;
    } },
    URL: {
      createObjectURL: (blob: Blob) => {
        const url = 'blob:f0-test/' + ++urlIndex;
        downloads.set(url, blob);
        return url;
      },
      revokeObjectURL: (url: string) => downloads.delete(url),
    },
    setTimeout: (callback: () => void) => { slowResponse = callback; },
    clearTimeout: () => { slowResponse = undefined; },
  });
  return {
    elements, buttons, warnings, sent, downloads,
    click: (action: string) => elements[action].onclick!(),
    deliver: (data: unknown, source?: unknown) => listener({ data, source }),
    reply: (fields: object, source?: unknown) => {
      const { action, requestId } = sent.at(-1)!;
      listener({ data: { pluginMessage: { type: 'f0-result', action, requestId, ...fields } }, source });
    },
    waitForResponse: () => slowResponse!(),
  };
}

test('the plugin UI accepts its import result from the Desktop host and displays warnings', async () => {
  const h = ui();
  let resolveRead!: (value: string) => void;
  h.elements.package.files![0].text = () => new Promise(resolve => { resolveRead = resolve; });
  const reading = h.click('import');
  assert.ok(h.buttons.every(button => button.disabled));
  assert.equal(h.elements.status.textContent, 'Обработка…');
  await h.click('import');
  assert.equal(h.sent.length, 0);
  resolveRead('{}');
  await reading;
  await h.click('import');
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].json, '{}');
  h.waitForResponse();
  assert.match(h.elements.status.textContent!, /проверьте холст/);
  assert.ok(h.buttons.every(button => button.disabled));
  await h.click('import');
  assert.equal(h.sent.length, 1);

  h.reply({ status: 'Создано фреймов: 1', diagnostics: [{ code: 'mask-unmapped', node: '4:22', detail: '<b>маска</b>' }] }, {});
  assert.ok(h.buttons.every(button => !button.disabled));
  assert.equal(h.elements.status.textContent, 'Создано фреймов: 1');
  assert.deepEqual(h.warnings.map(item => item.textContent), ['mask-unmapped · 4:22 · <b>маска</b>']);
});

test('the plugin UI ignores invalid or unrelated results and releases on a matching error', async () => {
  const h = ui();
  await h.click('import');
  h.deliver(undefined);
  h.deliver({ pluginMessage: { status: 'ложный успех' } });
  h.reply({ status: 'ложный успех', requestId: 'stale', diagnostics: [] });
  h.reply({ status: 'ложный успех', action: 'probe', diagnostics: [] });
  h.reply({ status: 'ложный успех', diagnostics: [null] });
  h.reply({ status: 'ложный успех', diagnostics: [], json: '{}' });
  h.reply({ status: 'ложный успех', error: 'false' });
  assert.equal(h.elements.status.textContent, 'Обработка…');
  assert.ok(h.buttons.every(button => button.disabled));
  assert.ok(h.elements.download.hidden);

  h.reply({ status: 'SHA-256 ресурса не совпадает', error: true });
  assert.equal(h.elements.status.textContent, 'SHA-256 ресурса не совпадает');
  assert.ok(h.buttons.every(button => !button.disabled));
  h.reply({ status: 'поздний ответ', diagnostics: [] });
  assert.equal(h.elements.status.textContent, 'SHA-256 ресурса не совпадает');
});

test('the plugin UI offers JSON and PNG downloads with the correct bytes', async () => {
  const h = ui();
  const link = h.elements.download;
  const json = '{"format":"kartochnaya-figma-f0"}';
  await h.click('export');
  h.reply({ status: 'Файл обмена готов.', json: {}, diagnostics: [] });
  assert.ok(link.hidden);
  h.reply({ status: 'Файл обмена готов.', json, diagnostics: [] });
  assert.equal(link.hidden, false);
  assert.equal(link.download, 'kartochnaya-figma-f0.json');
  const jsonUrl = link.href!;
  assert.equal(h.downloads.get(jsonUrl)?.type, 'application/json');
  assert.equal(await h.downloads.get(jsonUrl)?.text(), json);

  const png = new Uint8Array(readFileSync(new URL('../../tests/fixtures/sample.png', import.meta.url)));
  await h.click('png');
  assert.equal(h.downloads.has(jsonUrl), false);
  h.reply({ status: 'PNG готов.', png: [...png] });
  assert.ok(link.hidden);
  h.reply({ status: 'PNG готов.', png }, {});
  assert.ok(h.buttons.every(button => !button.disabled));
  assert.equal(link.hidden, false);
  assert.equal(link.download, 'figma-f0.png');
  const blob = h.downloads.get(link.href!)!;
  assert.equal(blob.type, 'image/png');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), png);
});
