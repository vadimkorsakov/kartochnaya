import { crc32, deflateSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { strToU8, zipSync } from 'fflate';
import { fromExchange, toExchange } from './kartochnaya.mjs';
import { layer, template } from './fixtures/model.mjs';
import { decodeBytes, type Packet } from './exchange.ts';

function png(seed: number, size: number) {
  const chunk = (name: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const head = Buffer.alloc(4), tail = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const pixels = Buffer.alloc((1 + size * 3) * size);
  for (let y = 0, i = 0; y < size; y++) {
    i++;
    for (let x = 0; x < size * 3; x++, i++) {
      seed = Math.imul(seed, 1664525) + 1013904223 | 0;
      pixels[i] = seed >>> 24;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(pixels, { level: 1 })), chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const image = png(1, 960);
const tinyImage = template.elements.find(e => e.imageSrc).imageSrc.split(',')[1];
const unique = [image, png(2, 960), png(3, 960)];
const base = { width: 420, height: 300, background: '#ffffff', elements: [], groups: [] };
const doc = (slideCount: number, layerCount: number, element = (i: number) => layer(String(i))) => {
  const slides = Array.from({ length: slideCount }, (_, s) => ({
    ...base, id: 's-' + s, elements: Array.from({ length: layerCount / slideCount }, (_, i) => element(i)),
  }));
  return {
    ...slides[0], id: 'bench', title: 'Синтетический тест', type: 'card', slides, activeSlideIndex: 0,
  };
};
const photo = (i: number, images: string[]) => layer(String(i), {
  type: 'image', fillType: 'image', imageSrc: 'data:image/png;base64,' + images[i % images.length],
});
const list = (n: number) => {
  const lines = Array.from({ length: n }, (_, i) => 'Пункт ' + i + ': веб 👩‍💻 — 1/2');
  let cursor = 0;
  const paragraphRuns = [], textRuns = [];
  for (const line of lines) {
    paragraphRuns.push({ start: cursor, style: { listKind: 'ordered', listIndent: 18 } });
    textRuns.push({ start: cursor, end: cursor + 4, style: { fontWeight: '700' } });
    cursor += line.length + 1;
  }
  return doc(1, 1, () => layer('list', {
    type: 'text', text: lines.join('\n'), fontFamily: 'Inter', paragraphRuns, textRuns, typography: { enabled: true },
  }));
};
const deep = doc(1, 4, i => layer(String(i), { groupId: 'g23', width: 88, rotation: 17,
  layerMaskSrc: 'data:image/png;base64,' + image,
  effects: Array.from({ length: 16 }, (_, j) => ({ id: 'effect-' + j, type: 'dropShadow', radius: 5 })) }));
deep.groups = Array.from({ length: 24 }, (_, i) => ({ id: 'g' + i, parentId: i ? 'g' + (i - 1) : null }));

const scenarios = [
  ['1 × 10', doc(1, 10)], ['1 × 100', doc(1, 100)], ['10 × 30', doc(10, 300)], ['20 × 50', doc(20, 1000)],
  ['100 copies of one small PNG', doc(1, 100, i => photo(i, [tinyImage]))],
  ['100 copies of one 960 px PNG', doc(1, 100, i => photo(i, [image]))],
  ['3 unique PNGs', doc(1, 3, i => photo(i, unique))],
  ['100 list items', list(100)], ['400 list items', list(400)], ['24 groups and 64 effects', deep],
] as const;
const median = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
const round = (n: number) => Math.round(n * 10) / 10;
const f0zip = (packet: Packet) => {
  const paths = Object.fromEntries(packet.assets.map(image => [
    'assets/' + image.id + '.png', [decodeBytes(image.data), { level: 0 as const }],
  ] as const));
  return zipSync({
    'manifest.json': strToU8(JSON.stringify({ ...packet, assets: packet.assets.map(({ id, mime }) => ({ id, mime })) })),
    ...paths,
  });
};

console.log('scenario\tjson B\tzip B\tassets\tencode ms\tstringify ms\tparse ms\tdecode ms\tretained RSS MiB\twarnings\tdecoded');
for (const [label, source] of scenarios) {
  const samples = [], repeats = 7;
  for (let i = 0; i < repeats; i++) {
    global.gc?.();
    const before = process.memoryUsage().rss;
    const t0 = performance.now(), packet = toExchange([source]), t1 = performance.now();
    const json = JSON.stringify(packet), t2 = performance.now();
    const parsed: Packet = JSON.parse(json), t3 = performance.now();
    let next = 0;
    let decoded = 'ok';
    try {
      fromExchange(parsed, { projectId: 'bench', now: 1, generateId: () => 'new-' + ++next });
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('превысят лимит модели')) throw error;
      decoded = 'inline limit';
    }
    const t4 = performance.now();
    const rss = Math.max(0, process.memoryUsage().rss - before) / 1024 ** 2;
    samples.push({
      sizes: [Buffer.byteLength(json), i === 0 ? f0zip(packet).length : 0],
      assets: packet.assets.length, warnings: packet.diagnostics.length, decoded,
      timings: [t1 - t0, t2 - t1, t3 - t2, t4 - t3, rss],
    });
  }
  const { sizes, assets, warnings, decoded } = samples[0];
  const timings = samples[0].timings.map((_, i) => round(median(samples.slice(1).map(row => row.timings[i]))));
  console.log([label, ...sizes, assets, ...timings, warnings, decoded].join('\t'));
}
