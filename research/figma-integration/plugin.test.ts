import assert from 'node:assert/strict';
import test from 'node:test';
import { createFrames } from './plugin/adapter.ts';
import { toExchange } from './kartochnaya.mjs';
import { template } from './fixtures/model.mjs';

function mockPlugin({ failImage = false } = {}) {
  const fonts: string[] = [];
  const all: ReturnType<typeof mockNode>[] = [];
  let images = 0;
  function mockNode(type: string) {
    const children: ReturnType<typeof mockNode>[] = [];
    const ranges: Array<{ start: number; end: number; kind: string; value: unknown }> = [];
    const pluginData = new Map<string, string>();
    const node = {
      type, children, ranges, pluginData, name: '', removed: false, characters: '',
      parent: null as ReturnType<typeof mockNode> | null,
      appendChild(child: ReturnType<typeof mockNode>) {
        if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
        child.parent = node;
        children.push(child);
      },
      remove() {
        this.removed = true;
        if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
      },
      resize() {},
      setPluginData(key: string, value: string) { pluginData.set(key, value); },
    };
    for (const kind of ['FontName', 'FontSize', 'Fills', 'LineHeight', 'LetterSpacing', 'TextDecoration', 'TextCase']) {
      Object.assign(node, {
        ['setRange' + kind]: (start: number, end: number, value: unknown) => ranges.push({ start, end, kind, value }),
      });
    }
    all.push(node);
    return node;
  }
  const api = {
    viewport: { center: { x: 10, y: 20 } },
    createFrame: () => mockNode('FRAME'),
    createRectangle: () => mockNode('RECTANGLE'),
    createEllipse: () => mockNode('ELLIPSE'),
    createText: () => mockNode('TEXT'),
    group(children: ReturnType<typeof mockNode>[], frame: ReturnType<typeof mockNode>) {
      const group = mockNode('GROUP');
      children.forEach(child => group.appendChild(child));
      frame.appendChild(group);
      return group;
    },
    createImage() {
      images++;
      if (failImage) throw new Error('test decoder failure');
      return { hash: 'image' };
    },
    listAvailableFontsAsync: async () => ['Regular', 'Bold'].map(style => ({ fontName: { family: 'Inter', style } })),
    loadFontAsync: async (font: { style: string }) => fonts.push(font.style),
  };
  return { api, all, fonts, imageCount: () => images };
}

test('constructs native node calls for groups, mixed text, reusable PNG and provenance', async () => {
  const m = mockPlugin();
  const result = await createFrames(m.api as unknown as PluginAPI, toExchange([template]));
  assert.equal(result.frames.length, 1);
  assert.deepEqual(m.all[0].children.map(n => n.type), ['RECTANGLE', 'GROUP']);
  const group = m.all[0].children[1];
  assert.deepEqual(group.children.map(n => n.type), ['ELLIPSE', 'RECTANGLE', 'TEXT', 'GROUP']);
  assert.ok(group.children[2].ranges.some(r => r.kind === 'FontSize' && r.start === 1 && r.end === 6 && r.value === 24));
  assert.equal(JSON.parse(group.children[2].pluginData.get('f0-layer-v1')!).origin, 'Текст');
  assert.equal(m.imageCount(), 1);
  assert.deepEqual(m.fonts, ['Regular', 'Bold']);
});

test('removes all newly created nodes on image decoder failure', async () => {
  const m = mockPlugin({ failImage: true });
  const unrelated = m.api.createRectangle();
  await assert.rejects(createFrames(m.api as unknown as PluginAPI, toExchange([template])), /decoder failure/);
  assert.equal(unrelated.removed, false);
  assert.ok(m.all.length > 2);
  assert.ok(m.all.slice(1).every(node => node.removed));
});
