import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { layer, series, template } from '../../research/figma-integration/fixtures/model.mjs';
import { validatePacket } from '../../research/figma-integration/exchange.ts';
import { toExchange } from '../../research/figma-integration/kartochnaya.mjs';
import { EXCHANGE_FORMAT, EXCHANGE_VERSION } from '../../src/exchange/index.mjs';

export const createdAt = '2026-12-04T00:00:00.000Z';

export function fixtureEnvelope(producer = 'fixture') {
  return {
    format: EXCHANGE_FORMAT,
    version: { ...EXCHANGE_VERSION },
    minReader: { ...EXCHANGE_VERSION },
    createdAt,
    producer: { id: producer, version: 'f0-fixture.1' },
    requiredCapabilities: [],
    diagnostics: [],
  };
}

export function minimalFixture() {
  return {
    ...fixtureEnvelope(),
    documents: [{ id: 'template', name: 'Пустой шаблон', kind: 'template', slides: [
      { id: 'canvas', name: 'Холст', width: 420, height: 300, nodes: [] },
    ] }],
    assets: [],
  };
}

export function figmaFixture(name) {
  return JSON.parse(readFileSync(new URL(
    '../../research/figma-integration/fixtures/figma-' + name + '.f0.json', import.meta.url,
  ), 'utf8'));
}

// The lab fixture migration is intentionally isolated from the v1 readers.
export function fromF0Fixture(input) {
  const { packet, bytes } = validatePacket(input);
  const knownNodes = new Map(), omittedFacets = [];
  function convertNode({ meta, children, ...node }, path) {
    const matches = knownNodes.get(node.id) ?? [];
    matches.push(path);
    knownNodes.set(node.id, matches);
    if (meta) {
      node.provenance = { source: 'kartochnaya', sourceId: meta.origin };
      const hints = { version: 1, origin: meta.origin };
      if (meta.clipBase) hints.clipBaseHint = meta.clipBase;
      if (meta.boundarySource) hints.boundarySourceHint = meta.boundarySource;
      if (meta.text !== undefined) hints.textSha256 = createHash('sha256').update(meta.text).digest('hex');
      if (meta.autoFontSize !== undefined) hints.autoFontSize = meta.autoFontSize;
      if (meta.paragraphRuns || meta.typography) omittedFacets.push(path);
      node.extensions = { kartochnaya: hints };
    }
    if (children) node.children = children.map((item, index) => convertNode(item, path + '/children/' + index));
    return node;
  }
  const documents = packet.documents.map((doc, i) => ({
    ...doc,
    slides: doc.slides.map((slide, j) => ({
      ...slide,
      nodes: slide.nodes.map((node, k) => convertNode(node, '/documents/' + i + '/slides/' + j + '/nodes/' + k)),
    })),
  }));
  const diagnostics = packet.diagnostics.map(({ code, node, detail }) => {
    const matches = knownNodes.get(node);
    return {
      severity: 'warning', code, path: matches?.length === 1 ? matches[0] : '',
      ...(detail === undefined ? {} : { detail }),
    };
  });
  for (const path of omittedFacets) diagnostics.push({ severity: 'warning', code: 'f0.facets-omitted', path });
  return {
    ...fixtureEnvelope(packet.producer),
    requiredCapabilities: bytes.size ? ['raster.png'] : [],
    diagnostics, documents,
    assets: [...bytes].map(([id, data]) => ({ id, mime: 'image/png', bytes: data })),
  };
}

export function f0Samples() {
  return {
    desktop: figmaFixture('desktop'),
    native: figmaFixture('native'),
    series: toExchange([series, template]),
    template: toExchange([template]),
  };
}

export function repeatedPngFixture(size, count) {
  const png = new PNG({ width: size, height: size });
  let seed = 1;
  for (let i = 0; i < png.data.length; i += 4) {
    for (let j = 0; j < 3; j++) {
      seed = Math.imul(seed, 1664525) + 1013904223 | 0;
      png.data[i + j] = seed >>> 24;
    }
    png.data[i + 3] = 255;
  }
  const data = PNG.sync.write(png, { colorType: 2 }).toString('base64');
  return toExchange([{
    ...template, elements: Array.from({ length: count }, (_, i) => layer('photo-' + i, {
      type: 'image', imageFit: 'fit', fillType: 'image', imageSrc: 'data:image/png;base64,' + data,
    })), groups: [],
  }]);
}
