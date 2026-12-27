import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { cropFields, cropTransform } from '../../../src/exchange/image-crop.mjs';
import { decodeExchange, EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
import { planKartochnayaImport, stageKartochnayaDocuments } from '../../../src/exchange/adapters/kartochnaya-import.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeRaster } from '../src/raster.ts';
import { controller } from '../src/controller.ts';
import { pluginBuildInfo } from '../src/build-info.ts';
import { VERSION } from '../src/protocol.ts';
import { exportPackage, ExportBlocked } from '../src/export.ts';
import { gradientInBox } from '../src/gradient.ts';
import { applyImport } from '../src/import.ts';
import { planImport } from '../src/preflight.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };
const solidPaint = (r: number, g: number, b: number, opacity = 1): SolidPaint => ({
  type: 'SOLID', color: { r, g, b }, opacity,
});
const f32 = (m: number[][]) => m.map(row => row.map(v => Math.fround(v))) as [[number, number, number], [number, number, number]];
const invert = ([[a, b, x], [c, d, y]]: [[number, number, number], [number, number, number]]) => {
  const det = a * d - b * c;
  return [[d / det, -b / det, (b * y - d * x) / det], [-c / det, a / det, (c * x - a * y) / det]] as [[number, number, number], [number, number, number]];
};

function makePng(width: number, height: number, color: [number, number, number, number] = [210, 60, 120, 255]) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      png.data[idx] = (color[0] + (x % 32)) & 255;
      png.data[idx + 1] = (color[1] + (y % 32)) & 255;
      png.data[idx + 2] = color[2];
      png.data[idx + 3] = color[3];
    }
  }
  return new Uint8Array(PNG.sync.write(png));
}

function makeHost(fallbackPng?: Uint8Array) {
  const defaultPng = fallbackPng ?? makePng(200, 120);
  const host = mockHost({
    imageBytes: defaultPng,
    imageDimensions: bytes => {
      const png = PNG.sync.read(Buffer.from(bytes));
      return { width: png.width, height: png.height };
    },
    fontNames: [
      { family: 'Inter', style: 'Regular' },
      { family: 'Inter', style: 'Bold' },
      { family: 'Arial', style: 'Regular' },
    ],
  });
  return host;
}

function makeRect(host: ReturnType<typeof makeHost>, parent: FrameNode | GroupNode, name: string, w: number, h: number, x = 0, y = 0) {
  const node = host.api.createRectangle();
  node.name = name;
  node.resize(w, h);
  node.x = x;
  node.y = y;
  parent.appendChild(node);
  return node;
}

function makeVector(host: ReturnType<typeof makeHost>, parent: FrameNode | GroupNode, name: string, network: VectorNetwork, w = 200, h = 200) {
  const node = host.api.createVector();
  node.name = name;
  node.resize(w, h);
  node.vectorNetwork = network;
  node.fills = [solidPaint(0.2, 0.5, 0.9)];
  node.strokes = [];
  parent.appendChild(node);
  return node;
}

function squareVertices(ox: number, oy: number, size: number) {
  return [
    { x: ox, y: oy }, { x: ox + size, y: oy },
    { x: ox + size, y: oy + size }, { x: ox, y: oy + size },
  ];
}

function squareSegments(offset: number) {
  return [
    { start: offset, end: offset + 1 },
    { start: offset + 1, end: offset + 2 },
    { start: offset + 2, end: offset + 3 },
    { start: offset + 3, end: offset },
  ];
}

function assertNoMutation(host: ReturnType<typeof makeHost>, createsBefore: number) {
  assert.equal(host.stats.creates, createsBefore, 'export must not create nodes in Figma');
  assert.equal(host.stats.commits, 0, 'export must not commit undo in Figma');
  assert.equal(host.stats.removes.length, 0, 'export must not remove nodes in Figma');
}

function make2000Frame(host: ReturnType<typeof makeHost>, name = 'Концертная афиша 2000') {
  const frame = host.api.createFrame();
  frame.name = name;
  frame.resize(2000, 2000);
  frame.fills = [solidPaint(0.08, 0.08, 0.12)];
  return frame;
}

// ---------------------------------------------------------------------------
// PRIORITY 1: export.vector false blockers
// ---------------------------------------------------------------------------

test('C8.2 P1 vector: multi-region same paint, fillStyleId matching node.fills, isolated vertex, unused fill on open stroke', async () => {
  const host = makeHost();
  const frame = make2000Frame(host);

  // 1) Multi-region sharing same paint + Color Style fillStyleId + isolated vertex
  const multi = makeVector(host, frame, 'Пикча', {
    vertices: [...squareVertices(0, 0, 100), ...squareVertices(150, 0, 100), { x: 400, y: 400 }],
    segments: [...squareSegments(0), ...squareSegments(4)],
    regions: [
      { windingRule: 'NONZERO', loops: [[0, 1, 2, 3]], fills: [solidPaint(0.2, 0.5, 0.9)], fillStyleId: 'S:color-1' },
      { windingRule: 'NONZERO', loops: [[4, 5, 6, 7]], fills: [solidPaint(0.2, 0.5, 0.9)], fillStyleId: 'S:color-1' },
    ],
  }, 250, 100);
  multi.fillStyleId = 'S:color-1';

  // 2) Filled vector without stroke with differing vertex strokeCap/strokeJoin (including mixed)
  const vertexCaps = makeVector(host, frame, 'Vertex caps no stroke', {
    vertices: squareVertices(0, 0, 120).map((v, i) => ({
      ...v, strokeCap: i === 0 ? 'ROUND' : 'SQUARE', strokeJoin: i % 2 ? 'BEVEL' : 'ROUND',
    })),
    segments: squareSegments(0),
    regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
  }, 120, 120);
  vertexCaps.strokeCap = host.api.mixed ?? 'NONE';
  vertexCaps.strokeJoin = 'MITER';

  // 3) Closed stroked vector where vertices have differing strokeCap (no degree-1 endpoints!)
  const closedStroked = makeVector(host, frame, 'Closed stroked caps', {
    vertices: squareVertices(0, 0, 100).map((v, i) => ({ ...v, strokeCap: i === 0 ? 'ROUND' : 'NONE' })),
    segments: squareSegments(0),
    regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
  }, 100, 100);
  closedStroked.strokes = [solidPaint(1, 0, 0)];
  closedStroked.strokeWeight = 4;

  // 4) Open stroked vector with regions: [] that still carries an unused node.fills
  const openWithUnusedFill = makeVector(host, frame, 'Open stroke unused fill', {
    vertices: [{ x: 0, y: 0 }, { x: 80, y: 40 }, { x: 160, y: 0 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }],
    regions: [],
  }, 160, 40);
  openWithUnusedFill.fills = [solidPaint(1, 1, 0)];
  openWithUnusedFill.strokes = [solidPaint(0, 0, 0)];
  openWithUnusedFill.strokeWeight = 3;

  const before = host.stats.creates;
  const result = await exportPackage(host.api, [frame], signal);
  assertNoMutation(host, before);
  const nodes = decodeExchange(result.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 4);
  assert.equal(nodes[0].kind, 'vector');
  assert.equal(nodes[1].kind, 'vector');
  assert.equal(nodes[2].kind, 'vector');
  assert.equal(nodes[3].kind, 'vector');
  assert.equal(nodes[3].fill, undefined, 'open stroked vector must drop unused fill');
  assert.ok(nodes[3].stroke);
});

test('C8.2 P1 vector: branched stroke, 1-segment straight line, inset bounds, cornerRadius via fillGeometry, split fill+stroke and multi-color regions', async () => {
  const host = makeHost();
  const frame = make2000Frame(host);

  // 1) Branched T-junction stroke (strokeCap NONE)
  const branch = host.api.createVector();
  branch.name = 'T-junction';
  branch.resize(100, 100);
  branch.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 100 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 1, end: 3 }],
    regions: [],
  };
  branch.fills = [];
  branch.strokes = [solidPaint(1, 1, 1)];
  branch.strokeWeight = 2;
  branch.strokeCap = 'NONE';
  branch.strokeJoin = 'ROUND';
  frame.appendChild(branch);

  // 2) Single straight horizontal 1-segment vector -> native line
  const hLine = host.api.createVector();
  hLine.name = 'Horizontal pen line';
  hLine.resize(200, 0);
  hLine.x = 100;
  hLine.y = 500;
  hLine.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 200, y: 0 }],
    segments: [{ start: 0, end: 1 }],
    regions: [],
  };
  hLine.fills = [];
  hLine.strokes = [solidPaint(0.9, 0.9, 0.9)];
  hLine.strokeWeight = 4;
  frame.appendChild(hLine);

  // 3) Inset vector bounds (contour starts at 20,30 size 100x80 inside 200x200 box)
  const inset = makeVector(host, frame, 'Inset vector', {
    vertices: [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 120, y: 110 }, { x: 20, y: 110 }],
    segments: squareSegments(0),
    regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
  }, 200, 200);
  inset.x = 40;
  inset.y = 50;

  // 4) Vector with cornerRadius > 0 and fillGeometry
  const rounded = makeVector(host, frame, 'Rounded vector', {
    vertices: squareVertices(0, 0, 100),
    segments: squareSegments(0),
    regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
  }, 100, 100);
  rounded.cornerRadius = 16;
  (rounded as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 16 0 L 84 0 C 92.8 0 100 7.2 100 16 L 100 84 C 100 92.8 92.8 100 84 100 L 16 100 C 7.2 100 0 92.8 0 84 L 0 16 C 0 7.2 7.2 0 16 0 Z' },
  ];

  // 5) Filled region + extra unfilled stroked tail -> decomposed into group [fill, stroke]
  const fillPlusTail = makeVector(host, frame, 'Fill + tail', {
    vertices: [...squareVertices(0, 0, 80), { x: 140, y: 40 }],
    segments: [...squareSegments(0), { start: 1, end: 4 }],
    regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
  }, 140, 80);
  fillPlusTail.strokes = [solidPaint(1, 0, 0)];
  fillPlusTail.strokeWeight = 3;
  fillPlusTail.strokeJoin = 'ROUND';

  // 6) Multi-color regions -> decomposed into group of native vectors
  const multiColor = makeVector(host, frame, 'Multi-color', {
    vertices: [...squareVertices(0, 0, 60), ...squareVertices(80, 0, 60)],
    segments: [...squareSegments(0), ...squareSegments(4)],
    regions: [
      { windingRule: 'NONZERO', loops: [[0, 1, 2, 3]], fills: [solidPaint(1, 0, 0)] },
      { windingRule: 'NONZERO', loops: [[4, 5, 6, 7]], fills: [solidPaint(0, 0, 1)] },
    ],
  }, 140, 60);
  multiColor.fills = host.api.mixed ?? [solidPaint(1, 0, 0)];

  const before = host.stats.creates;
  const result = await exportPackage(host.api, [frame], signal);
  assertNoMutation(host, before);
  const nodes = decodeExchange(result.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 6);
  assert.equal(nodes[0].kind, 'vector');
  assert.equal(nodes[1].kind, 'line');
  assert.equal(nodes[1].w, 200);
  assert.equal(nodes[2].kind, 'vector');
  assert.equal(nodes[2].w, 100);
  assert.equal(nodes[2].h, 80);
  assert.equal(nodes[2].transform[0][2], 60);
  assert.equal(nodes[2].transform[1][2], 80);
  assert.equal(nodes[3].kind, 'vector');
  assert.equal(nodes[4].kind, 'group');
  assert.equal(nodes[4].children.length, 2);
  assert.equal(nodes[5].kind, 'group');
  assert.equal(nodes[5].children.length, 2);
  assert.equal(nodes[5].children[0].fill.color, '#ff0000');
  assert.equal(nodes[5].children[1].fill.color, '#0000ff');
});

// ---------------------------------------------------------------------------
// PRIORITY 1 & 2: Shapes, Boolean ops, Strokes, Corners, Float32 Rigid
// ---------------------------------------------------------------------------

test('C8.2 P1/P2 shapes: mixed-radius rect, smoothed rect, arc/tiny ellipse, rounded polygon/star with image, boolean op, inside/outside strokes, float32 transform', async () => {
  const pngBytes = makePng(400, 300);
  const host = makeHost(pngBytes);
  const frame = make2000Frame(host);
  const imageHash = host.api.createImage(pngBytes).hash;

  // 1) Mixed corner radius rectangle
  const mixedRect = makeRect(host, frame, 'Mixed corners', 200, 120, 20, 20);
  (mixedRect as { cornerRadius: number | symbol }).cornerRadius = host.api.mixed ?? Symbol('mixed');
  Object.assign(mixedRect, { topLeftRadius: 30, topRightRadius: 0, bottomRightRadius: 15, bottomLeftRadius: 45 });
  mixedRect.fills = [solidPaint(0.1, 0.7, 0.4)];

  // 2) Smoothed rectangle with fillGeometry
  const smooth = makeRect(host, frame, 'Smooth rect', 100, 100, 250, 20);
  smooth.cornerRadius = 20;
  smooth.cornerSmoothing = 0.6;
  smooth.fills = [solidPaint(0.8, 0.3, 0.2)];
  (smooth as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 20 0 L 80 0 C 92 0 100 8 100 20 L 100 80 C 100 92 92 100 80 100 L 20 100 C 8 100 0 92 0 80 L 0 20 C 0 8 8 0 20 0 Z' },
  ];

  // 3) Donut ellipse (arcData innerRadius > 0)
  const donut = host.api.createEllipse();
  donut.name = 'Donut';
  donut.resize(120, 120);
  donut.arcData = { startingAngle: 0, endingAngle: Math.PI * 2, innerRadius: 0.5 };
  donut.fills = [solidPaint(0.9, 0.6, 0.1)];
  frame.appendChild(donut);

  // 4) Tiny 1x1 ellipse
  const dot = host.api.createEllipse();
  dot.name = 'Tiny dot';
  dot.resize(1, 1);
  dot.fills = [solidPaint(1, 1, 1)];
  frame.appendChild(dot);

  // 5) Rounded star with ImagePaint
  const star = host.api.createRectangle();
  Object.assign(star, {
    type: 'STAR', name: 'Rounded star photo', pointCount: 5, innerRadius: 0.45,
    width: 180, height: 180, x: 500, y: 100, cornerRadius: 8, cornerSmoothing: 0,
    fills: [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }],
    strokes: [],
  });
  frame.appendChild(star);

  // 6) BooleanOperationNode with fillGeometry
  const boolNode = host.api.createRectangle();
  Object.assign(boolNode, {
    type: 'BOOLEAN_OPERATION', name: 'Union badge', booleanOperation: 'UNION',
    width: 140, height: 100, x: 800, y: 100,
    fills: [solidPaint(0.4, 0.2, 0.9)], strokes: [],
    fillGeometry: [{ windingRule: 'NONZERO', data: 'M 0 0 L 140 0 L 140 100 L 0 100 Z' }],
  });
  frame.appendChild(boolNode);

  // 7) Rectangle with INSIDE stroke + fill
  const insideRect = makeRect(host, frame, 'Inside stroke', 200, 100, 20, 300);
  insideRect.fills = [solidPaint(0.2, 0.2, 0.2)];
  insideRect.strokes = [solidPaint(1, 1, 1)];
  insideRect.strokeWeight = 10;
  insideRect.strokeAlign = 'INSIDE';
  insideRect.cornerRadius = 20;

  // 8) Float32-noisy rigid transform
  const noisy = makeRect(host, frame, 'Float32 transform', 100, 100, 0, 0);
  const a = Math.cos(0.4), c = Math.sin(0.4);
  noisy.relativeTransform = [[a * 1.00004, -c * 0.99996, 300], [c * 1.00004, a * 0.99996, 400]];
  noisy.fills = [solidPaint(0.5, 0.5, 0.5)];

  // 9) Nested container with mixed corner radii
  const mixedFrame = host.api.createFrame();
  mixedFrame.name = 'Mixed frame';
  mixedFrame.resize(160, 100);
  mixedFrame.x = 600;
  mixedFrame.y = 400;
  (mixedFrame as { cornerRadius: number | symbol }).cornerRadius = host.api.mixed ?? Symbol('mixed');
  Object.assign(mixedFrame, { topLeftRadius: 24, topRightRadius: 4, bottomRightRadius: 24, bottomLeftRadius: 4 });
  mixedFrame.fills = [solidPaint(0.1, 0.2, 0.8)];
  frame.appendChild(mixedFrame);

  const before = host.stats.creates;
  const result = await exportPackage(host.api, [frame], signal);
  assertNoMutation(host, before);
  const nodes = decodeExchange(result.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 9);
  assert.equal(nodes[0].kind, 'vector');
  assert.equal(nodes[1].kind, 'vector');
  assert.equal(nodes[2].kind, 'vector');
  assert.equal(nodes[3].kind, 'vector');
  assert.equal(nodes[4].kind, 'vector');
  assert.ok(nodes[4].image);
  assert.equal(nodes[5].kind, 'vector');
  assert.equal(nodes[6].kind, 'group');
  assert.equal(nodes[6].children[1].w, 190);
  assert.equal(nodes[6].children[1].h, 90);
  assert.equal(nodes[7].kind, 'rect');
  assert.equal(nodes[8].kind, 'group');
  assert.equal(nodes[8].children[0].kind, 'vector');
});

// ---------------------------------------------------------------------------
// PRIORITY 1 & 2: Image Paints, Paint Stacks, 1:1 Photo Mask, Clip Frame, Opacity Pushdown
// ---------------------------------------------------------------------------

test('C8.2 P1/P2 images & containers: float32 CROP, rotated FILL/FIT, paint stack, 1:1 mask, clip frame photo, opacity pushdown', async () => {
  const pngBytes = makePng(640, 480);
  const host = makeHost(pngBytes);
  const frame = make2000Frame(host);
  const imageHash = host.api.createImage(pngBytes).hash;

  // 1) Float32-quantized CROP on «Пикча»
  const cropRect = makeRect(host, frame, 'Пикча', 2000, 1200, 0, 0);
  const cropMat = cropTransform({ w: 2000, h: 1200, x: -5, y: 3, zoom: 1.25, rotation: 14, flipX: false, flipY: false, mode: 'crop' }, { w: 2000, h: 1200 }, { width: 640, height: 480 });
  cropRect.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash, imageTransform: f32(invert(cropMat)), rotation: 90 }];

  // 2) Rotated FILL ImagePaint (90 deg)
  const rotFill = makeRect(host, frame, 'Rotated FILL', 400, 600, 50, 50);
  rotFill.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash, rotation: 90, filters: { exposure: 1e-7, contrast: -0 } as ImageFilters }];

  // 3) Multi-fill NORMAL paint stack [IMAGE, GRADIENT] + 0-opacity extra paint
  const stacked = makeRect(host, frame, 'Photo + scrim', 600, 400, 100, 100);
  stacked.fills = [
    { type: 'IMAGE', scaleMode: 'FILL', imageHash },
    {
      type: 'GRADIENT_LINEAR', opacity: 0.7,
      gradientTransform: [[0, 1, 0], [-1, 0, 1]],
      gradientStops: [
        { position: 0, color: { r: 0, g: 0, b: 0, a: 0 } },
        { position: 1, color: { r: 0, g: 0, b: 0, a: 0.9 } },
      ],
    },
    solidPaint(1, 0, 0, 0),
  ];

  // 4) 1-to-1 photo mask group (ellipse mask inside photo rect)
  const maskEllipse = host.api.createEllipse();
  maskEllipse.name = 'Circle mask';
  maskEllipse.resize(300, 300);
  maskEllipse.x = 150;
  maskEllipse.y = 150;
  maskEllipse.isMask = true;
  (maskEllipse as { maskType?: string }).maskType = 'VECTOR';
  maskEllipse.fills = [solidPaint(1, 1, 1)];
  frame.appendChild(maskEllipse);
  const maskedPhoto = makeRect(host, frame, 'Masked photo', 500, 500, 50, 50);
  maskedPhoto.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];
  const maskGroup = host.api.group([maskEllipse, maskedPhoto], frame);
  maskGroup.name = 'Avatar mask';

  // 5) Nested clipping frame wrapping single overflowing photo
  const clipFrame = host.api.createFrame();
  clipFrame.name = 'Clip photo frame';
  clipFrame.resize(300, 200);
  clipFrame.x = 900;
  clipFrame.y = 900;
  clipFrame.fills = [];
  clipFrame.clipsContent = true;
  clipFrame.cornerRadius = 16;
  frame.appendChild(clipFrame);
  const innerPhoto = makeRect(host, clipFrame, 'Big photo', 500, 400, -100, -100);
  innerPhoto.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];

  // 6) Nested group with opacity < 1 and disjoint children (pushdown)
  const a = makeRect(host, frame, 'A', 100, 100, 0, 0);
  a.fills = [solidPaint(1, 0, 0)];
  const b = makeRect(host, frame, 'B', 100, 100, 200, 0);
  b.fills = [solidPaint(0, 0, 1)];
  const faded = host.api.group([a, b], frame);
  faded.name = 'Faded disjoint';
  faded.opacity = 0.5;

  const before = host.stats.creates;
  const result = await exportPackage(host.api, [frame], signal);
  assertNoMutation(host, before);
  const nodes = decodeExchange(result.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 6);
  assert.equal(nodes[0].image.mode, 'CROP');
  assert.equal(nodes[1].image.mode, 'CROP');
  assert.equal(nodes[2].kind, 'group');
  assert.equal(nodes[2].children.length, 2);
  assert.ok(nodes[2].children[0].image);
  assert.ok(nodes[2].children[1].gradient);
  assert.equal(nodes[3].kind, 'ellipse');
  assert.equal(nodes[3].image.mode, 'CROP');
  assert.equal(nodes[4].kind, 'rect');
  assert.equal(nodes[4].corner, 16);
  assert.equal(nodes[4].image.mode, 'CROP');
  assert.equal(nodes[5].kind, 'group');
  assert.equal(nodes[5].children[0].opacity, 0.5);
  assert.equal(nodes[5].children[1].opacity, 0.5);
});

// ---------------------------------------------------------------------------
// PRIORITY 1: Text & Effect false blockers
// ---------------------------------------------------------------------------

test('C8.2 P1 text & effects: hidden stroke, single-para spacing, unused hanging flags, default OT features, no-op effects, polygon shadow', async () => {
  const host = makeHost();
  const frame = make2000Frame(host);

  const text = host.api.createText();
  text.name = 'Title';
  text.fontName = { family: 'Inter', style: 'Bold' };
  text.characters = 'Concert Night';
  text.textAutoResize = 'NONE';
  text.resize(800, 120);
  text.fills = [solidPaint(1, 1, 1)];
  text.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, visible: false }];
  text.paragraphSpacing = 24; // single paragraph -> ignored
  text.hangingList = true; // no list -> ignored
  text.hangingPunctuation = true; // no punctuation -> ignored
  const origSegments = text.getStyledTextSegments.bind(text);
  text.getStyledTextSegments = (fields) => origSegments(fields).map(seg => ({
    ...seg, openTypeFeatures: { KERN: true, LIGA: true, CLIG: true, CALT: true, SS01: false },
  }));
  frame.appendChild(text);

  // No-op effects on a polygon (radius 0 blur, alpha 0 shadow) + real drop shadow
  const poly = host.api.createRectangle();
  Object.assign(poly, {
    type: 'POLYGON', name: 'Shadowed poly', pointCount: 6, width: 200, height: 200,
    fills: [solidPaint(0.3, 0.7, 0.9)], strokes: [],
    effects: [
      { type: 'LAYER_BLUR', radius: 0, visible: true },
      { type: 'DROP_SHADOW', radius: 10, offset: { x: 4, y: 8 }, color: { r: 0, g: 0, b: 0, a: 0 }, spread: 0, blendMode: 'NORMAL', visible: true },
      { type: 'DROP_SHADOW', radius: 12, offset: { x: 2, y: 6 }, color: { r: 0, g: 0, b: 0, a: 0.5 }, spread: 0, blendMode: 'NORMAL', visible: true, showShadowBehindNode: true },
    ],
  });
  frame.appendChild(poly);

  const before = host.stats.creates;
  const result = await exportPackage(host.api, [frame], signal);
  assertNoMutation(host, before);
  const nodes = decodeExchange(result.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].kind, 'text');
  assert.equal(nodes[0].text.value, 'Concert Night');
  assert.equal(nodes[1].kind, 'vector');
  assert.equal(nodes[1].effect?.kind, 'DROP_SHADOW');
});

// ---------------------------------------------------------------------------
// PRIORITY 3: Explicit Local Raster Fallback & Hard Blockers
// ---------------------------------------------------------------------------

test('C8.2 P3 fallback: off returns candidates without rasterizing; apply isolates only failing layer and round-trips', async () => {
  const photoPng = makePng(300, 200, [40, 120, 220, 255]);
  const fallbackPng = makePng(400, 300, [255, 80, 40, 255]);
  const host = makeHost(fallbackPng);
  const frame = make2000Frame(host);
  const photoHash = host.api.createImage(photoPng).hash;

  const bgText = host.api.createText();
  bgText.name = 'Editable headline';
  bgText.fontName = { family: 'Inter', style: 'Bold' };
  bgText.characters = 'LIVE SHOW 2026';
  bgText.textAutoResize = 'NONE';
  bgText.resize(900, 120);
  bgText.x = 100;
  bgText.y = 100;
  bgText.fills = [solidPaint(1, 1, 1)];
  frame.appendChild(bgText);

  // Layer with truly anisotropic crop (1.25x vertical stretch) -> needs explicit fallback
  const anisotropic = makeRect(host, frame, 'Пикча', 400, 300, 200, 400);
  anisotropic.fills = [{
    type: 'IMAGE', scaleMode: 'CROP', imageHash: photoHash,
    imageTransform: [[1, 0, 0], [0, 1.25, 0]],
  }];
  let exportAsyncCalls = 0;
  anisotropic.exportAsync = async () => { exportAsyncCalls++; return fallbackPng; };

  // Angular gradient -> needs explicit fallback
  const angular = makeRect(host, frame, 'Angular badge', 240, 240, 800, 400);
  angular.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1,
    gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [
      { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
      { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
    ],
  }];
  angular.exportAsync = async () => { exportAsyncCalls++; return makePng(240, 240, [80, 200, 90, 255]); };

  // Overlapping group with opacity < 1 -> needs explicit fallback
  const ov1 = makeRect(host, frame, 'OV1', 150, 150, 100, 900);
  ov1.fills = [solidPaint(1, 0, 0)];
  const ov2 = makeRect(host, frame, 'OV2', 150, 150, 150, 950);
  ov2.fills = [solidPaint(0, 1, 0)];
  const ovGroup = host.api.group([ov1, ov2], frame);
  ovGroup.name = 'Overlapping faded';
  ovGroup.opacity = 0.6;
  ovGroup.exportAsync = async () => { exportAsyncCalls++; return makePng(200, 200, [120, 120, 0, 255]); };

  // Text with visible stroke -> needs explicit fallback and flags losesTextEditability = true
  const strokedText = host.api.createText();
  strokedText.name = 'Stroked title';
  strokedText.fontName = { family: 'Inter', style: 'Bold' };
  strokedText.characters = 'NEON';
  strokedText.textAutoResize = 'NONE';
  strokedText.resize(300, 100);
  strokedText.x = 1200;
  strokedText.y = 400;
  strokedText.fills = [solidPaint(1, 1, 1)];
  strokedText.strokes = [solidPaint(0, 0, 0)];
  strokedText.strokeWeight = 4;
  strokedText.exportAsync = async () => { exportAsyncCalls++; return makePng(300, 100, [255, 255, 255, 255]); };
  frame.appendChild(strokedText);

  const before = host.stats.creates;
  // Default (off) must NOT rasterize and must expose candidates with hasHardBlockers === false
  await assert.rejects(
    exportPackage(host.api, [frame], signal),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(err.hasHardBlockers, false);
      assert.equal(err.fallbackCandidates.length, 4);
      assert.equal(err.fallbackCandidates.find(c => c.layerName === 'Пикча')?.losesTextEditability, false);
      assert.equal(err.fallbackCandidates.find(c => c.layerName === 'Stroked title')?.losesTextEditability, true);
      return true;
    },
  );
  assert.equal(exportAsyncCalls, 0, 'off mode must never call exportAsync');
  assertNoMutation(host, before);

  // Apply mode rasterizes ONLY the 4 failing layers, keeping headline native & editable
  const applied = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(exportAsyncCalls, 4);
  assertNoMutation(host, before);
  const packet = decodeExchange(applied.bytes).value;
  const nodes = packet.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 5);
  assert.equal(nodes[0].kind, 'text');
  assert.equal(nodes[0].text.value, 'LIVE SHOW 2026');
  assert.equal(nodes[1].kind, 'rect');
  assert.equal(nodes[1].name, 'Пикча');
  assert.equal(nodes[1].opacity, 1);
  assert.equal(nodes[1].image.mode, 'FILL');
  assert.equal(packet.diagnostics.filter((d: { code: string }) => d.code === 'export.raster-fallback').length, 4);

  // Unused photoPng must have been excluded cleanly (no graph.asset-unused)
  assert.equal(packet.assets.length, 4);

  // Full import into КАРТОЧНАЯ model + round-trip back to Figma
  const importPlan = await planKartochnayaImport(applied.bytes, { validatePixels: decodeRaster });
  let id = 0;
  const [doc] = await stageKartochnayaDocuments(importPlan, {
    projectId: 'p1', generateId: () => 'c82-' + ++id,
    faces: new Map([[JSON.stringify(['Inter', 'Bold']), { family: 'Inter', weight: '700', style: 'normal' }]]),
  });
  assert.equal(doc.elements.length, 5);
  assert.equal(doc.elements[0].type, 'text');
  assert.equal(doc.elements[1].name, 'Пикча');
  const reencoded = await encodeKartochnayaSnapshotWithImages(doc, {
    createdAt: '2026-12-25T10:00:00.000Z', validatePixels: decodeRaster,
    resolveFontFace: ({ style }: { style: string }) => style === 'italic' ? 'Italic' : 'Bold',
  });
  assert.equal(reencoded.ok, true, JSON.stringify(reencoded.diagnostics));
  const figmaPlan = await planImport(host.api, reencoded.bytes, signal, () => {});
  assert.deepEqual((await figmaPlan.fonts.check([], signal)).missing, []);
  const appliedBack = applyImport(host.api, figmaPlan, '', () => true, []);
  assert.equal(appliedBack.count, 1);
});

test('C8.2 P3 hard blockers are NEVER rasterized even when rasterFallback is apply', async () => {
  const host = makeHost();
  const frame = make2000Frame(host);
  let calls = 0;

  const mult = makeRect(host, frame, 'Blend multiply', 100, 100);
  mult.blendMode = 'MULTIPLY';
  mult.fills = [solidPaint(1, 0, 0)];
  mult.exportAsync = async () => { calls++; return makePng(100, 100); };

  const bgBlur = makeRect(host, frame, 'Bg blur', 100, 100);
  bgBlur.fills = [solidPaint(1, 1, 1, 0.5)];
  bgBlur.effects = [{ type: 'BACKGROUND_BLUR', radius: 10, visible: true }];
  bgBlur.exportAsync = async () => { calls++; return makePng(100, 100); };

  const hiddenBad = makeRect(host, frame, 'Hidden incompatible', 100, 100);
  hiddenBad.visible = false;
  hiddenBad.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  hiddenBad.exportAsync = async () => { calls++; return makePng(100, 100); };

  // Loose mask directly in root frame (not isolated container)
  const looseMask = makeRect(host, frame, 'Loose mask', 100, 100);
  looseMask.isMask = true;
  looseMask.fills = [solidPaint(1, 1, 1)];
  looseMask.exportAsync = async () => { calls++; return makePng(100, 100); };

  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(err.hasHardBlockers, true);
      const codes = err.diagnostics.map(d => d.code);
      assert.ok(codes.includes('export.blend'));
      assert.ok(codes.includes('export.effect-type'));
      assert.ok(codes.includes('export.mask'));
      return true;
    },
  );
  assert.equal(calls, 0, 'hard blockers must never call exportAsync');
});

test('C8.2 P3 dedicated mask group (LUMINANCE / multi-child) isolates cleanly without affecting siblings', async () => {
  const host = makeHost();
  const frame = make2000Frame(host);
  let calls = 0;

  const sibling = makeRect(host, frame, 'Native sibling', 300, 120, 50, 50);
  sibling.fills = [solidPaint(0.2, 0.8, 0.4)];

  const mask = makeRect(host, frame, 'Lum mask', 200, 200, 100, 300);
  mask.isMask = true;
  (mask as { maskType?: string }).maskType = 'LUMINANCE';
  mask.fills = [solidPaint(1, 1, 1)];
  const layer1 = makeRect(host, frame, 'Masked A', 220, 220, 90, 290);
  layer1.fills = [solidPaint(1, 0, 0)];
  const layer2 = makeRect(host, frame, 'Masked B', 120, 120, 140, 340);
  layer2.fills = [solidPaint(0, 0, 1)];
  const maskGroup = host.api.group([mask, layer1, layer2], frame);
  maskGroup.name = 'Luminance mask group';
  maskGroup.exportAsync = async () => { calls++; return makePng(200, 200, [180, 90, 200, 255]); };

  const before = host.stats.creates;
  await assert.rejects(exportPackage(host.api, [frame], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.hasHardBlockers, false);
    assert.equal(err.fallbackCandidates.length, 1);
    assert.equal(err.fallbackCandidates[0].layerName, 'Luminance mask group');
    return true;
  });
  assert.equal(calls, 0);

  const applied = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(calls, 1);
  assertNoMutation(host, before);
  const nodes = decodeExchange(applied.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].name, 'Native sibling');
  assert.equal(nodes[0].fill.color, '#33cc66');
  assert.equal(nodes[1].name, 'Luminance mask group');
  assert.equal(nodes[1].image.mode, 'FILL');
});

test('C8.2 P3 overlapping faded group with unsupported child produces one isolated fallback', async () => {
  const host = makeHost();
  const frame = make2000Frame(host);
  let calls = 0;

  const a = makeRect(host, frame, 'Angular child', 160, 160, 100, 100);
  a.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  a.exportAsync = async () => { calls++; return makePng(160, 160); };
  const b = makeRect(host, frame, 'Overlap child', 160, 160, 140, 140);
  b.fills = [solidPaint(0, 1, 0)];
  const group = host.api.group([a, b], frame);
  group.name = 'Overlapping container';
  group.opacity = 0.6;
  group.exportAsync = async () => { calls++; return makePng(200, 200, [100, 150, 200, 255]); };

  await assert.rejects(exportPackage(host.api, [frame], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.hasHardBlockers, false);
    assert.equal(err.fallbackCandidates.length, 1);
    assert.equal(err.fallbackCandidates[0].layerName, 'Overlapping container');
    return true;
  });
  assert.equal(calls, 0);

  const applied = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(calls, 1);
  const nodes = decodeExchange(applied.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].name, 'Overlapping container');
  assert.equal(nodes[0].image.mode, 'FILL');
});

// ===========================================================================
// C8.2-R1 REGRESSION TESTS (Gemini independent review findings P1-1..P2-15)
// ===========================================================================

const waitEvents = () => new Promise(resolve => setImmediate(resolve));

test('R1 P1-1 consent binding: stale edit invalidates consentToken, bypass blocked, selection clears, >128 fails export.fallback-budget', async () => {
  const sent: Record<string, unknown>[] = [];
  const host = makeHost(makePng(160, 120));
  const rawSend = host.api.ui.postMessage;
  host.api.ui.postMessage = msg => { sent.push(msg as Record<string, unknown>); rawSend(msg); };
  const session = '0123456789abcdef0123456789abcdef';
  const handle = controller(host.api, false);

  const frame = make2000Frame(host);
  let calls = 0;
  const bad = makeRect(host, frame, 'Пикча', 160, 120, 40, 40);
  bad.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  bad.exportAsync = async () => { calls++; return makePng(160, 120); };

  const text = host.api.createText();
  text.name = 'Подпись';
  text.fontName = { family: 'Inter', style: 'Regular' };
  text.characters = 'LIVE';
  text.textAutoResize = 'NONE';
  text.resize(200, 60);
  text.x = 40;
  text.y = 220;
  text.fills = [solidPaint(1, 1, 1)];
  text.exportAsync = async () => { calls++; return makePng(200, 60); };
  frame.appendChild(text);

  host.select([frame]);
  handle({ v: VERSION, session, request: 0, seq: 0, kind: 'hello', build: pluginBuildInfo(false) });

  // 1) Initial export emits offer with consentToken and nodeId
  sent.length = 0;
  handle({ v: VERSION, session, request: 1, seq: 0, kind: 'export', format: 'kartofx', frameIds: [frame.id], series: false });
  for (let i = 0; i < 20 && !sent.some(m => m.kind === 'export-fallback' || m.kind === 'error'); i++) await waitEvents();
  const offer1 = sent.find(m => m.kind === 'export-fallback') as {
    consentToken?: string;
    candidates: { nodeId?: string; layerName: string; losesTextEditability: boolean }[];
  } | undefined;
  assert.ok(offer1, 'expected initial export-fallback offer');
  assert.match(offer1.consentToken ?? '', /^[a-f0-9]{64}$/);
  assert.equal(offer1.candidates.length, 1);
  assert.equal(offer1.candidates[0].nodeId, bad.id);
  assert.equal(calls, 0);

  // 2) Mutate text layer in same frame to add visible stroke -> old consentToken MUST be rejected with 0 exports
  text.strokes = [solidPaint(1, 1, 0)];
  text.strokeWeight = 2;
  sent.length = 0;
  handle({
    v: VERSION, session, request: 2, seq: 0, kind: 'export', format: 'kartofx',
    frameIds: [frame.id], series: false, fallbackConsent: offer1.consentToken,
  });
  for (let i = 0; i < 20 && !sent.some(m => m.kind === 'export-fallback' || m.kind === 'error' || m.kind === 'download'); i++) await waitEvents();
  assert.equal(calls, 0, 'stale consent must execute 0 exportAsync calls');
  const offer2 = sent.find(m => m.kind === 'export-fallback') as typeof offer1;
  assert.ok(offer2, 'stale consent must emit fresh export-fallback offer');
  assert.equal(offer2.candidates.length, 2);
  assert.ok(offer2.candidates.some(c => c.layerName === 'Подпись' && c.losesTextEditability === true));
  assert.notEqual(offer2.consentToken, offer1.consentToken);

  // 3) Direct bypass with forged consentToken without matching pending offer MUST NOT rasterize
  sent.length = 0;
  handle({
    v: VERSION, session, request: 3, seq: 0, kind: 'export', format: 'kartofx',
    frameIds: [frame.id], series: false, fallbackConsent: 'f'.repeat(64),
  });
  for (let i = 0; i < 20 && !sent.some(m => m.kind === 'export-fallback' || m.kind === 'error' || m.kind === 'download'); i++) await waitEvents();
  assert.equal(calls, 0, 'forged consent must never rasterize');
  assert.ok(sent.some(m => m.kind === 'export-fallback'));

  // 4) Selection change invalidates pending consent
  host.select([]);
  host.select([frame]);
  sent.length = 0;
  handle({
    v: VERSION, session, request: 4, seq: 0, kind: 'export', format: 'kartofx',
    frameIds: [frame.id], series: false, fallbackConsent: offer2.consentToken,
  });
  for (let i = 0; i < 20 && !sent.some(m => m.kind === 'export-fallback' || m.kind === 'error' || m.kind === 'download'); i++) await waitEvents();
  assert.equal(calls, 0, 'consent cleared on selection change must not rasterize');

  // 5) >128 fallback candidates -> hard blocker export.fallback-budget (no truncation)
  const bigHost = makeHost(makePng(16, 16));
  const bigFrame = make2000Frame(bigHost);
  let bigCalls = 0;
  for (let i = 0; i < 129; i++) {
    const r = makeRect(bigHost, bigFrame, 'Bad ' + i, 16, 16, (i % 16) * 20, Math.floor(i / 16) * 20);
    r.fills = [{
      type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
    }];
    r.exportAsync = async () => { bigCalls++; return makePng(16, 16); };
  }
  await assert.rejects(
    exportPackage(bigHost.api, [bigFrame], signal),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(err.hasHardBlockers, true);
      assert.ok(err.diagnostics.some(d => d.code === 'export.fallback-budget'));
      return true;
    },
  );
  assert.equal(bigCalls, 0);
});

test('R1 P1-2 mask hidden 3rd child, descendant hard blockers in isolated container, and no stale native diagnostics', async () => {
  // 1) Mask with 2 visible + 1 hidden child MUST NOT silently drop the hidden child
  const img = makePng(100, 100);
  const host = makeHost(img);
  const frame = make2000Frame(host);
  const hash = host.api.createImage(img).hash;
  let calls = 0;

  const mask = makeRect(host, frame, 'Mask', 100, 100, 0, 0);
  mask.isMask = true;
  (mask as { maskType?: string }).maskType = 'VECTOR';
  mask.fills = [solidPaint(1, 1, 1)];
  const photo = makeRect(host, frame, 'Photo', 100, 100, 0, 0);
  photo.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  const hidden = makeRect(host, frame, 'Hidden 3rd', 50, 50, 10, 10);
  hidden.visible = false;
  hidden.fills = [solidPaint(0, 1, 0)];
  const g1 = host.api.group([mask, photo, hidden], frame);
  g1.name = 'Mask with hidden child';
  g1.exportAsync = async () => { calls++; return img; };

  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(err.hasHardBlockers, true);
      return true;
    },
  );
  assert.equal(calls, 0);

  // 2) Faded group with corrupt image descendant MUST block before exportAsync
  const host2 = makeHost(img);
  const f2 = make2000Frame(host2);
  const badHash = host2.api.createImage(img).hash;
  const imgObj = host2.api.getImageByHash(badHash)!;
  imgObj.getBytesAsync = async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  let calls2 = 0;
  const c1 = makeRect(host2, f2, 'Corrupt photo', 100, 100, 0, 0);
  c1.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: badHash }];
  const c2 = makeRect(host2, f2, 'Overlap', 100, 100, 20, 20);
  c2.fills = [solidPaint(1, 0, 0)];
  const fg = host2.api.group([c1, c2], f2);
  fg.name = 'Faded corrupt';
  fg.opacity = 0.5;
  fg.exportAsync = async () => { calls2++; return img; };

  await assert.rejects(
    exportPackage(host2.api, [f2], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(err.hasHardBlockers, true);
      assert.ok(err.diagnostics.some(d => d.code.startsWith('image.')));
      return true;
    },
  );
  assert.equal(calls2, 0);

  // 3) Rejected native warning rollback: nested frame with cornerSmoothing warning + angular gradient fallback
  const host3 = makeHost(img);
  const f3 = make2000Frame(host3);
  const nf = host3.api.createFrame();
  nf.name = 'Smoothed angular frame';
  nf.resize(200, 200);
  nf.cornerRadius = 20;
  nf.cornerSmoothing = 0.6;
  nf.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  nf.exportAsync = async () => makePng(200, 200);
  f3.appendChild(nf);
  const res3 = await exportPackage(host3.api, [f3], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(res3.diagnostics.some(d => d.code === 'export.frame-corners'), false, 'abandoned native warning must not leak');
  assert.equal(res3.diagnostics.some(d => d.code === 'export.raster-fallback'), true);
});

test('R1 P1-3 rotated 90/270 FILL/FIT exact targetScale (no coverScale error or hidden clamp)', async () => {
  const wide = makePng(1000, 500);
  const fourThree = makePng(640, 480);
  const host = makeHost(wide);
  const frame = make2000Frame(host);
  const wideHash = host.api.createImage(wide).hash;
  const ftHash = host.api.createImage(fourThree).hash;

  const r90 = makeRect(host, frame, 'Wide90Fill', 500, 1000, 0, 0);
  r90.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: wideHash, rotation: 90 }];
  const r270 = makeRect(host, frame, 'Wide270Fill', 500, 1000, 600, 0);
  r270.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: wideHash, rotation: 270 }];
  const f90Fit = makeRect(host, frame, 'Fit90', 400, 600, 1200, 0);
  f90Fit.fills = [{ type: 'IMAGE', scaleMode: 'FIT', imageHash: ftHash, rotation: 90 }];
  const f270Fill = makeRect(host, frame, 'Fill270', 400, 600, 1200, 700);
  f270Fill.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: ftHash, rotation: 270 }];

  const result = await exportPackage(host.api, [frame], signal);
  const nodes = decodeExchange(result.bytes).value.documents[0].slides[0].nodes;

  const checkAxes = (mat: [[number, number, number], [number, number, number]], w: number, h: number, aw: number, ah: number, expectedScale: number, expectedRot: number) => {
    const [[a, b], [c, d]] = mat;
    const u = a * w / aw, v = c * h / aw;
    const p = b * w / ah, q = d * h / ah;
    const hLen = Math.hypot(u, v), vLen = Math.hypot(p, q);
    assert.ok(Math.abs(hLen - expectedScale) < 1e-4, `expected hLen ${expectedScale}, got ${hLen}`);
    assert.ok(Math.abs(vLen - expectedScale) < 1e-4, `expected vLen ${expectedScale}, got ${vLen}`);
    assert.ok(Math.abs(u * p + v * q) < 1e-4, 'axes must be orthogonal');
    const cf = cropFields(mat, w, h, { width: aw, height: ah });
    assert.ok(cf, 'cropFields must accept matrix');
    assert.ok(Math.abs(cf.cropRotation - expectedRot) < 1e-4, `expected rot ${expectedRot}, got ${cf.cropRotation}`);
    assert.ok(Math.abs(cf.cropX) < 1e-4 && Math.abs(cf.cropY) < 1e-4, 'must stay centered');
  };

  checkAxes(nodes[0].image.transform, 500, 1000, 1000, 500, 1.0, -90);
  checkAxes(nodes[1].image.transform, 500, 1000, 1000, 500, 1.0, 90);
  checkAxes(nodes[2].image.transform, 400, 600, 640, 480, Math.min(400 / 480, 600 / 640), -90);
  checkAxes(nodes[3].image.transform, 400, 600, 640, 480, Math.max(400 / 480, 600 / 640), 90);
});

test('R1 P1-4 inheritedOpacity preserved on fallback replacement and forbidden on overlapping splits', async () => {
  const png = makePng(100, 100);
  const host = makeHost(png);
  const frame = make2000Frame(host);
  const hash = host.api.createImage(png).hash;

  // 1) Disjoint native + fallback under opacity 0.5 -> BOTH must have opacity 0.5
  const nat = makeRect(host, frame, 'Native', 100, 100, 0, 0);
  nat.fills = [solidPaint(1, 0, 0)];
  const fb = makeRect(host, frame, 'Fallback', 100, 100, 200, 0);
  fb.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  fb.exportAsync = async () => png;
  const gDisjoint = host.api.group([nat, fb], frame);
  gDisjoint.name = 'Disjoint faded';
  gDisjoint.opacity = 0.5;

  // 2) Single RECTANGLE IMAGE+GRADIENT under opacity 0.5 -> must NOT push 0.5 onto split siblings
  const multi = makeRect(host, frame, 'MultiFill', 120, 120, 400, 0);
  multi.fills = [
    { type: 'IMAGE', scaleMode: 'FILL', imageHash: hash },
    {
      type: 'GRADIENT_LINEAR', opacity: 0.8, gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [{ position: 0, color: { r: 0, g: 0, b: 0, a: 0 } }, { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } }],
    },
  ];
  const gMulti = host.api.group([multi], frame);
  gMulti.name = 'Faded multiFill';
  gMulti.opacity = 0.5;
  gMulti.exportAsync = async () => makePng(120, 120);

  // 3) Nested FRAME with opacity 0.5, solid bg + child -> must NOT lose bg opacity or split opacity
  const nf = host.api.createFrame();
  nf.name = 'Faded frame';
  nf.resize(200, 200);
  nf.x = 700;
  nf.y = 0;
  nf.opacity = 0.5;
  nf.fills = [solidPaint(0, 0, 1)];
  const nfc = makeRect(host, nf, 'Child', 100, 100, 50, 50);
  nfc.fills = [solidPaint(1, 1, 0)];
  nf.exportAsync = async () => makePng(200, 200);
  frame.appendChild(nf);

  const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  const nodes = decodeExchange(res.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes[0].kind, 'group');
  assert.equal(nodes[0].children[0].opacity, 0.5);
  assert.equal(nodes[0].children[1].opacity, 0.5, 'fallback replacement must keep inheritedOpacity 0.5');
  assert.equal(nodes[1].kind, 'rect', 'faded group around multiFill must fall back as one raster');
  assert.equal(nodes[1].name, 'Faded multiFill');
  assert.equal(nodes[1].opacity, 1);
  assert.equal(nodes[2].kind, 'rect', 'faded nested frame with bg+child must fall back as one raster');
  assert.equal(nodes[2].name, 'Faded frame');
  assert.equal(nodes[2].opacity, 1);
});

test('R1 P1-5 composite crop fallback replaces whole SceneNode slot (multiFill, offsetStroke, nested clipFrame, root hard blocker)', async () => {
  const photo = makePng(200, 200);
  const host = makeHost(photo);
  const frame = make2000Frame(host);
  const hash = host.api.createImage(photo).hash;
  const anisoMat: [[number, number, number], [number, number, number]] = [[1, 0, 0], [0, 1.5, 0]];
  let calls = 0;

  // 1) IMAGE (anisotropic CROP) + GRADIENT
  const r1 = makeRect(host, frame, 'ImgGradAniso', 200, 200, 0, 0);
  r1.fills = [
    { type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat },
    {
      type: 'GRADIENT_LINEAR', opacity: 0.5, gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [{ position: 0, color: { r: 0, g: 0, b: 0, a: 0 } }, { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } }],
    },
  ];
  r1.exportAsync = async () => { calls++; return photo; };

  // 2) INSIDE stroke + anisotropic CROP
  const r2 = makeRect(host, frame, 'StrokeAniso', 200, 200, 250, 0);
  r2.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat }];
  r2.strokes = [solidPaint(1, 0, 0)];
  r2.strokeAlign = 'INSIDE';
  r2.strokeWeight = 8;
  r2.exportAsync = async () => { calls++; return photo; };

  // 3) Nested clipFrame + anisotropic CROP child
  const cf = host.api.createFrame();
  cf.name = 'ClipAniso';
  cf.resize(200, 200);
  cf.x = 500;
  cf.y = 0;
  cf.fills = [];
  cf.clipsContent = true;
  const cfi = makeRect(host, cf, 'ClippedAnisoPhoto', 300, 300, -50, -50);
  cfi.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat }];
  cfi.exportAsync = async () => { calls++; return photo; };
  cf.exportAsync = async () => { calls++; return photo; };
  frame.appendChild(cf);

  await assert.rejects(exportPackage(host.api, [frame], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.hasHardBlockers, false);
    assert.equal(err.fallbackCandidates.length, 3);
    assert.equal(new Set(err.fallbackCandidates.map(c => c.nodeId)).size, 3);
    return true;
  });
  assert.equal(calls, 0);

  const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(calls, 3);
  const nodes = decodeExchange(res.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 3);
  assert.equal(nodes[0].kind, 'rect');
  assert.equal(nodes[0].name, 'ImgGradAniso');
  assert.equal(nodes[1].kind, 'rect');
  assert.equal(nodes[1].name, 'StrokeAniso');
  assert.equal(nodes[2].kind, 'rect');
  assert.equal(nodes[2].name, 'ClipAniso');

  // 4) Root FRAME with anisotropic CROP background -> hard blocker on offer
  const rootHost = makeHost(photo);
  const rootFrame = make2000Frame(rootHost);
  const rHash = rootHost.api.createImage(photo).hash;
  rootFrame.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: rHash, imageTransform: anisoMat }];
  await assert.rejects(exportPackage(rootHost.api, [rootFrame], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.hasHardBlockers, true);
    return true;
  });
});

test('R1 P1-6 real figma.mixed Symbol on multi-region VECTOR fills and closed VECTOR strokeCap (open rejected)', async () => {
  const host = makeHost();
  const frame = make2000Frame(host);

  // 1) Multi-region VECTOR with real Symbol fills
  const multi = host.api.createVector();
  multi.name = 'MixedFillsVec';
  multi.resize(200, 100);
  (multi as unknown as { fills: unknown }).fills = host.api.mixed;
  multi.vectorNetwork = {
    vertices: [
      { x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 100 }, { x: 0, y: 100 },
      { x: 120, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 120, y: 100 },
    ],
    segments: [
      { start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 },
      { start: 4, end: 5 }, { start: 5, end: 6 }, { start: 6, end: 7 }, { start: 7, end: 4 },
    ],
    regions: [
      { windingRule: 'NONZERO', loops: [[0, 1, 2, 3]], fills: [solidPaint(1, 0, 0)] },
      { windingRule: 'NONZERO', loops: [[4, 5, 6, 7]], fills: [solidPaint(0, 0, 1)] },
    ],
  };
  frame.appendChild(multi);

  // 2) Closed VECTOR with mixed strokeCap
  const closed = host.api.createVector();
  closed.name = 'ClosedMixedCap';
  closed.resize(100, 100);
  closed.x = 250;
  closed.fills = [];
  closed.strokes = [solidPaint(0, 1, 0)];
  closed.strokeWeight = 4;
  (closed as unknown as { strokeCap: unknown }).strokeCap = host.api.mixed;
  closed.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [],
  };
  frame.appendChild(closed);

  const res = await exportPackage(host.api, [frame], signal);
  const nodes = decodeExchange(res.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes[0].kind, 'group');
  assert.equal(nodes[0].children[0].fill.color, '#ff0000');
  assert.equal(nodes[0].children[1].fill.color, '#0000ff');
  assert.equal(nodes[1].kind, 'vector');
  assert.equal(nodes[1].stroke.cap, undefined);

  // 3) Control: open VECTOR with mixed strokeCap MUST be rejected
  const openHost = makeHost();
  const openFrame = make2000Frame(openHost);
  const openVec = openHost.api.createVector();
  openVec.name = 'OpenMixedCap';
  openVec.resize(100, 100);
  openVec.fills = [];
  openVec.strokes = [solidPaint(1, 0, 0)];
  openVec.strokeWeight = 4;
  (openVec as unknown as { strokeCap: unknown }).strokeCap = openHost.api.mixed;
  openVec.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 50, y: 80 }, { x: 100, y: 0 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }],
    regions: [],
  };
  openFrame.appendChild(openVec);
  await assert.rejects(exportPackage(openHost.api, [openFrame], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.fallbackCandidates[0].code, 'export.stroke');
    return true;
  });
});

test('R1 P1-7 gradientInBox subtracts dx/dy offset on off-center VECTOR (LINEAR and RADIAL)', async () => {
  const host = makeHost();
  const frame = make2000Frame(host);

  const vec = host.api.createVector();
  vec.name = 'OffCenterLinear';
  vec.resize(200, 200);
  vec.fills = [{
    type: 'GRADIENT_LINEAR', opacity: 1,
    gradientTransform: [[1, 0, 0], [0, 1, 0]], // 0 -> 1 horizontally across full 200px node
    gradientStops: [
      { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
      { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
    ],
  }];
  // Geometry sits strictly in x=[100..200], y=[0..200] -> box.x=100, box.w=100
  vec.vectorNetwork = {
    vertices: [{ x: 100, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 100, y: 200 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
  };
  frame.appendChild(vec);

  const radVec = host.api.createVector();
  radVec.name = 'OffCenterRadial';
  radVec.resize(200, 200);
  radVec.x = 300;
  radVec.fills = [{
    type: 'GRADIENT_RADIAL', opacity: 1,
    gradientTransform: [[1, 0, 0], [0, 1, 0]], // center (0.5, 0.5) in node -> (100, 100)
    gradientStops: [
      { position: 0, color: { r: 1, g: 1, b: 0, a: 1 } },
      { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } },
    ],
  }];
  radVec.vectorNetwork = {
    vertices: [{ x: 100, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 100, y: 200 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
  };
  frame.appendChild(radVec);

  const res = await exportPackage(host.api, [frame], signal);
  const nodes = decodeExchange(res.bytes).value.documents[0].slides[0].nodes;
  assert.ok(Math.abs(nodes[0].gradient.start[0] - (-1)) < 1e-4, `expected start x -1, got ${nodes[0].gradient.start[0]}`);
  assert.ok(Math.abs(nodes[0].gradient.end[0] - 1) < 1e-4, `expected end x 1, got ${nodes[0].gradient.end[0]}`);
  assert.ok(Math.abs(nodes[1].gradient.start[0] - 0) < 1e-4, `expected radial center x 0 (shifted by dx=100), got ${nodes[1].gradient.start[0]}`);
});

test('R1 P1-8 ALPHA mask requires proven opaque fill (gradient alpha, opacity 0.5, empty rejected; opaque/VECTOR native)', async () => {
  const img = makePng(100, 100);
  const makeMaskGroup = (host: ReturnType<typeof makeHost>, frame: FrameNode, name: string, maskType: string | undefined, fills: Paint[]) => {
    const hash = host.api.createImage(img).hash;
    const m = makeRect(host, frame, name + ' mask', 80, 80, 10, 10);
    m.isMask = true;
    if (maskType) (m as { maskType?: string }).maskType = maskType;
    m.fills = fills;
    const p = makeRect(host, frame, name + ' photo', 100, 100, 0, 0);
    p.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
    const g = host.api.group([m, p], frame);
    g.name = name;
    return g;
  };

  for (const [label, fills] of [
    ['Alpha gradient', [{
      type: 'GRADIENT_LINEAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [{ position: 0, color: { r: 1, g: 1, b: 1, a: 1 } }, { position: 1, color: { r: 1, g: 1, b: 1, a: 0 } }],
    }]] as [string, Paint[]][],
    ['Alpha solid 0.5', [solidPaint(1, 1, 1, 0.5)]],
    ['Alpha empty', []],
  ]) {
    const host = makeHost(img);
    const frame = make2000Frame(host);
    makeMaskGroup(host, frame, label, 'ALPHA', fills);
    await assert.rejects(exportPackage(host.api, [frame], signal), (err: unknown) => {
      assert.ok(err instanceof ExportBlocked, `${label} must not convert natively`);
      assert.equal(err.hasHardBlockers, false, `${label} should be isolatable fallback`);
      return true;
    });
  }

  // Controls: opaque ALPHA and VECTOR mask convert natively
  const ctrlHost = makeHost(img);
  const ctrlFrame = make2000Frame(ctrlHost);
  makeMaskGroup(ctrlHost, ctrlFrame, 'OpaqueAlpha', 'ALPHA', [solidPaint(0, 0, 0, 1)]);
  makeMaskGroup(ctrlHost, ctrlFrame, 'VectorMask', 'VECTOR', []);
  const res = await exportPackage(ctrlHost.api, [ctrlFrame], signal);
  assert.equal(decodeExchange(res.bytes).value.documents[0].slides[0].nodes.length, 2);
});

test('R1 P1-9 donut 2 fills, sharp rect OUTSIDE corner=0, pill cornerRadius 999 clamped, tiny ellipse 10x10 INSIDE strokeWeight 9', async () => {
  const host = makeHost();
  const frame = make2000Frame(host);

  // 1) Donut ELLIPSE with 2 fills
  const donut = host.api.createEllipse();
  donut.name = 'Donut2Fills';
  donut.resize(200, 200);
  donut.arcData = { startingAngle: 0, endingAngle: 2 * Math.PI, innerRadius: 0.5 };
  donut.fills = [solidPaint(1, 0, 0), solidPaint(0, 1, 0, 0.5)];
  frame.appendChild(donut);

  // 2) Sharp RECTANGLE with OUTSIDE stroke 10
  const sharp = makeRect(host, frame, 'SharpOutside', 100, 100, 250, 0);
  sharp.cornerRadius = 0;
  sharp.fills = [solidPaint(0, 0, 1)];
  sharp.strokes = [solidPaint(1, 1, 0)];
  sharp.strokeAlign = 'OUTSIDE';
  sharp.strokeWeight = 10;

  // 3) Pill RECTANGLE 100x40 with cornerRadius 999
  const pill = makeRect(host, frame, 'Pill999', 100, 40, 400, 0);
  pill.cornerRadius = 999;
  pill.fills = [solidPaint(1, 0, 1)];
  const pillStroke = makeRect(host, frame, 'PillStroke999', 100, 40, 550, 0);
  pillStroke.cornerRadius = 999;
  pillStroke.fills = [solidPaint(0, 1, 1)];
  pillStroke.strokes = [solidPaint(0, 0, 0)];
  pillStroke.strokeAlign = 'OUTSIDE';
  pillStroke.strokeWeight = 6;

  // 4) Tiny ELLIPSE 10x10 with INSIDE strokeWeight 9 (stroke box 1x1 < 2)
  const mini = host.api.createEllipse();
  mini.name = 'MiniEllipseInside';
  mini.resize(10, 10);
  mini.x = 700;
  mini.fills = [solidPaint(1, 0, 0)];
  mini.strokes = [solidPaint(0, 0, 0)];
  mini.strokeAlign = 'INSIDE';
  mini.strokeWeight = 9;
  frame.appendChild(mini);

  const res = await exportPackage(host.api, [frame], signal);
  const nodes = decodeExchange(res.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes[0].kind, 'group');
  assert.equal(nodes[0].children[0].kind, 'vector', 'donut fill 1 must stay vector');
  assert.equal(nodes[0].children[1].kind, 'vector', 'donut fill 2 must stay vector');
  assert.equal(nodes[1].children[1].corner, 0, 'sharp rect OUTSIDE stroke must keep corner 0');
  assert.ok(nodes[2].corner <= 20, `pill corner must be clamped <= 20, got ${nodes[2].corner}`);
  assert.ok(nodes[3].children[0].corner <= 20);
  assert.ok(nodes[3].children[1].corner <= 23);
  assert.equal(nodes[4].children[1].kind, 'vector', '1x1 ellipse stroke must emit vector');
});

test('R1 P1-10 per-vertex cap before line, line with LAYER_BLUR never emits effect on line, rounded vector rejects open tail / multi-color fillGeometry', async () => {
  // 1) 1-segment horizontal line with ARROW_LINES vertex cap
  const h1 = makeHost();
  const f1 = make2000Frame(h1);
  const arrow = h1.api.createVector();
  arrow.name = 'ArrowCapLine';
  arrow.resize(100, 2);
  arrow.fills = [];
  arrow.strokes = [solidPaint(0, 0, 0)];
  arrow.strokeWeight = 2;
  arrow.vectorNetwork = {
    vertices: [{ x: 0, y: 0, strokeCap: 'ARROW_LINES' }, { x: 100, y: 0 }],
    segments: [{ start: 0, end: 1 }],
    regions: [],
  };
  f1.appendChild(arrow);
  await assert.rejects(exportPackage(h1.api, [f1], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.fallbackCandidates[0].code, 'export.vector');
    return true;
  });

  // 2) Diagonal 1-segment line with LAYER_BLUR -> exports as vector (NOT line with forbidden effect)
  const h2 = makeHost();
  const f2 = make2000Frame(h2);
  const diag = h2.api.createVector();
  diag.name = 'BlurredDiagLine';
  diag.resize(100, 100);
  diag.fills = [];
  diag.strokes = [solidPaint(0, 0, 0)];
  diag.strokeWeight = 2;
  diag.effects = [{ type: 'LAYER_BLUR', radius: 4, visible: true }];
  diag.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 100 }],
    segments: [{ start: 0, end: 1 }],
    regions: [],
  };
  f2.appendChild(diag);
  const r2 = await exportPackage(h2.api, [f2], signal);
  const n2 = decodeExchange(r2.bytes).value.documents[0].slides[0].nodes[0];
  assert.equal(n2.kind, 'vector');
  assert.equal(n2.effect?.kind, 'LAYER_BLUR');

  // 3) Rounded vector with closed region + open stroked tail -> must NOT drop tail via fillGeometry
  const h3 = makeHost();
  const f3 = make2000Frame(h3);
  const tail = h3.api.createVector();
  tail.name = 'RoundedTail';
  tail.resize(150, 100);
  tail.cornerRadius = 10;
  tail.fills = [solidPaint(1, 0, 0)];
  tail.strokes = [solidPaint(0, 0, 0)];
  tail.strokeWeight = 2;
  tail.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 150, y: 100 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }, { start: 2, end: 4 }],
    regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
  };
  (tail as { fillGeometry?: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 10 0 L 90 0 L 100 100 L 0 100 Z' },
  ];
  f3.appendChild(tail);
  await assert.rejects(exportPackage(h3.api, [f3], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.fallbackCandidates[0].code, 'export.vector');
    return true;
  });
});

test('R1 P2-11..P2-15: nested decorate fallback, cornerSmoothing without fillGeometry, acute star handles, unused line fill, branched dash/MITER, mask vec.box', async () => {
  // P2-11: nested FRAME with angular gradient is fallback candidate (not hard blocker)
  const h11 = makeHost();
  const f11 = make2000Frame(h11);
  const nf = h11.api.createFrame();
  nf.name = 'NestedAngularFrame';
  nf.resize(120, 120);
  nf.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  f11.appendChild(nf);
  await assert.rejects(exportPackage(h11.api, [f11], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.hasHardBlockers, false);
    assert.equal(err.fallbackCandidates[0].layerName, 'NestedAngularFrame');
    return true;
  });

  // P2-12a: RECTANGLE cornerSmoothing without fillGeometry rejects (not silent circular arc)
  const h12 = makeHost();
  const f12 = make2000Frame(h12);
  const smooth = makeRect(h12, f12, 'SmoothNoFG', 100, 100);
  smooth.cornerRadius = 20;
  smooth.cornerSmoothing = 0.6;
  smooth.fills = [solidPaint(1, 0, 0)];
  await assert.rejects(exportPackage(h12.api, [f12], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.hasHardBlockers, false);
    assert.equal(err.fallbackCandidates[0].code, 'export.vector');
    return true;
  });

  // P2-12b: Acute 5-point star with cornerRadius=15 cubic handles stay inside vertex bounds
  const hStar = makeHost();
  const fStar = make2000Frame(hStar);
  const star = hStar.api.createRectangle();
  Object.assign(star, {
    type: 'STAR', name: 'AcuteStar', pointCount: 5, innerRadius: 0.2, cornerRadius: 15,
    width: 200, height: 200, fills: [solidPaint(1, 0.8, 0)], strokes: [],
  });
  fStar.appendChild(star);
  const starRes = await exportPackage(hStar.api, [fStar], signal);
  const starNode = decodeExchange(starRes.bytes).value.documents[0].slides[0].nodes[0];
  assert.ok(starNode.w <= 200 && starNode.h <= 200, 'acute star handles must not overshoot bounding box');

  // P2-13: open 1-segment diagonal vector with unused fills + strokes exports as line
  const h13 = makeHost();
  const f13 = make2000Frame(h13);
  const openLine = h13.api.createVector();
  openLine.name = 'OpenLineUnusedFill';
  openLine.resize(100, 0);
  openLine.fills = [solidPaint(1, 0, 0)];
  openLine.strokes = [solidPaint(0, 0, 0)];
  openLine.strokeWeight = 2;
  openLine.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    segments: [{ start: 0, end: 1 }],
    regions: [],
  };
  f13.appendChild(openLine);
  const r13 = await exportPackage(h13.api, [f13], signal);
  assert.equal(decodeExchange(r13.bytes).value.documents[0].slides[0].nodes[0].kind, 'line');

  // P2-14: T-junction branched stroke with MITER join rejects
  const h14 = makeHost();
  const f14 = make2000Frame(h14);
  const tee = h14.api.createVector();
  tee.name = 'TeeMiter';
  tee.resize(100, 100);
  tee.fills = [];
  tee.strokes = [solidPaint(0, 0, 0)];
  tee.strokeWeight = 4;
  tee.strokeJoin = 'MITER';
  tee.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 100 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 1, end: 3 }],
    regions: [],
  };
  f14.appendChild(tee);
  await assert.rejects(exportPackage(h14.api, [f14], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.fallbackCandidates[0].code, 'export.vector');
    return true;
  });

  // P2-15: mixed-corner mask with non-zero box.x/y includes box offset in transform
  const img = makePng(100, 100);
  const h15 = makeHost(img);
  const f15 = make2000Frame(h15);
  const hash = h15.api.createImage(img).hash;
  const mm = makeRect(h15, f15, 'OffsetMask', 100, 100, 20, 30);
  mm.isMask = true;
  (mm as { maskType?: string }).maskType = 'VECTOR';
  mm.cornerRadius = h15.api.mixed as unknown as number;
  mm.cornerSmoothing = 0.5;
  mm.topLeftRadius = 10; mm.topRightRadius = 10; mm.bottomRightRadius = 0; mm.bottomLeftRadius = 0;
  (mm as { fillGeometry?: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 15 10 L 85 10 L 85 90 L 15 90 Z' },
  ];
  const mp = makeRect(h15, f15, 'MaskedPhoto', 100, 100, 20, 30);
  mp.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  const mg = h15.api.group([mm, mp], f15);
  mg.name = 'OffsetMaskGroup';
  const r15 = await exportPackage(h15.api, [f15], signal);
  const n15 = decodeExchange(r15.bytes).value.documents[0].slides[0].nodes[0];
  assert.equal(n15.kind, 'vector');
  assert.equal(n15.transform[0][2], 35, 'mask transform x must include vec.box.x=15 (20+15=35)');
  assert.equal(n15.transform[1][2], 40, 'mask transform y must include vec.box.y=10 (30+10=40)');
});

// ===========================================================================
// C8.2-R2 REGRESSION TESTS (ChatGPT independent review: P1-1..P1-4, P2-1..P2-3)
// ===========================================================================

function linearParam(
  grad: { start: [number, number]; end: [number, number] },
  w: number, h: number, px: number, py: number,
) {
  const sx = grad.start[0] * w, sy = grad.start[1] * h;
  const ux = (grad.end[0] - grad.start[0]) * w, uy = (grad.end[1] - grad.start[1]) * h;
  return ((px - sx) * ux + (py - sy) * uy) / (ux * ux + uy * uy);
}

test('R2 P1-1 stale consent: adding text inside candidate group, mutating content/sibling, and async drift during export', async () => {
  // 1) Semi-transparent overlapping group already containing T1 -> add T2 -> old consentToken rejected
  const sent: Record<string, unknown>[] = [];
  const host = makeHost(makePng(160, 120));
  const rawSend = host.api.ui.postMessage;
  host.api.ui.postMessage = msg => { sent.push(msg as Record<string, unknown>); rawSend(msg); };
  const session = 'abcdef0123456789abcdef0123456789';
  const handle = controller(host.api, false);

  const frame = make2000Frame(host, 'R2 Consent');
  let calls = 0;

  const bg = makeRect(host, frame, 'BG', 200, 120, 40, 40);
  bg.fills = [solidPaint(0.2, 0.3, 0.8)];
  const t1 = host.api.createText();
  t1.name = 'T1';
  t1.fontName = { family: 'Inter', style: 'Regular' };
  t1.characters = 'First';
  t1.textAutoResize = 'NONE';
  t1.resize(160, 40);
  t1.x = 50;
  t1.y = 60;
  t1.fills = [solidPaint(1, 1, 1)];
  frame.appendChild(t1);
  const group = host.api.group([bg, t1], frame);
  group.name = 'FadedGroupWithText';
  group.opacity = 0.5;
  group.exportAsync = async () => { calls++; return makePng(200, 120); };

  const sibling = makeRect(host, frame, 'Sibling', 80, 80, 400, 40);
  sibling.fills = [solidPaint(0, 1, 0)];

  host.select([frame]);
  handle({ v: VERSION, session, request: 0, seq: 0, kind: 'hello', build: pluginBuildInfo(false) });

  // Initial export -> offer1
  sent.length = 0;
  handle({ v: VERSION, session, request: 1, seq: 0, kind: 'export', format: 'kartofx', frameIds: [frame.id], series: false });
  for (let i = 0; i < 40 && !sent.some(m => m.kind === 'export-fallback' || m.kind === 'error'); i++) await waitEvents();
  const offer1 = sent.find(m => m.kind === 'export-fallback') as { consentToken: string; candidates: { losesTextEditability: boolean }[] } | undefined;
  assert.ok(offer1, 'expected initial offer');
  assert.equal(offer1.candidates.length, 1);
  assert.equal(offer1.candidates[0].losesTextEditability, true);

  // Add second text layer T2 inside the SAME group without changing selection
  const t2 = host.api.createText();
  t2.name = 'T2';
  t2.fontName = { family: 'Inter', style: 'Regular' };
  t2.characters = 'Second secret';
  t2.textAutoResize = 'NONE';
  t2.resize(160, 40);
  t2.x = 60;
  t2.y = 80;
  t2.fills = [solidPaint(1, 1, 0)];
  group.appendChild(t2);

  sent.length = 0;
  handle({ v: VERSION, session, request: 2, seq: 0, kind: 'export', format: 'kartofx', frameIds: [frame.id], series: false, fallbackConsent: offer1.consentToken });
  for (let i = 0; i < 40 && !sent.some(m => m.kind === 'export-fallback' || m.kind === 'error' || m.kind === 'download'); i++) await waitEvents();
  assert.equal(calls, 0, 'adding T2 inside candidate group must invalidate old consentToken');
  const offer2 = sent.find(m => m.kind === 'export-fallback') as { consentToken: string } | undefined;
  assert.ok(offer2, 'must re-offer after adding T2');
  assert.notEqual(offer2.consentToken, offer1.consentToken);

  // 2) Mutating text characters inside candidate group invalidates consentToken
  t2.characters = 'Modified!';
  sent.length = 0;
  handle({ v: VERSION, session, request: 3, seq: 0, kind: 'export', format: 'kartofx', frameIds: [frame.id], series: false, fallbackConsent: offer2.consentToken });
  for (let i = 0; i < 40 && !sent.some(m => m.kind === 'export-fallback' || m.kind === 'error' || m.kind === 'download'); i++) await waitEvents();
  assert.equal(calls, 0, 'mutating T2 characters must invalidate consentToken');
  const offer3 = sent.find(m => m.kind === 'export-fallback') as { consentToken: string } | undefined;
  assert.ok(offer3);
  assert.notEqual(offer3.consentToken, offer2.consentToken);

  // 3) Mutating native sibling in same frame invalidates consentToken
  sibling.fills = [solidPaint(1, 0, 1)];
  sent.length = 0;
  handle({ v: VERSION, session, request: 4, seq: 0, kind: 'export', format: 'kartofx', frameIds: [frame.id], series: false, fallbackConsent: offer3.consentToken });
  for (let i = 0; i < 40 && !sent.some(m => m.kind === 'export-fallback' || m.kind === 'error' || m.kind === 'download'); i++) await waitEvents();
  assert.equal(calls, 0, 'mutating sibling in same frame must invalidate consentToken');
  assert.ok(sent.some(m => m.kind === 'export-fallback'));

  // 4) Async mutation during getBytesAsync (Phase 1) -> export.stale-state, 0 exportAsync
  const hAsync1 = makeHost(makePng(100, 100));
  const fAsync1 = make2000Frame(hAsync1);
  const imgHash = hAsync1.api.createImage(makePng(100, 100)).hash;
  const imgObj = hAsync1.api.getImageByHash(imgHash)!;
  const origBytes = imgObj.getBytesAsync.bind(imgObj);
  const pRect = makeRect(hAsync1, fAsync1, 'Photo', 100, 100, 0, 0);
  pRect.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: imgHash }];
  let asyncCalls1 = 0;
  const ang1 = makeRect(hAsync1, fAsync1, 'Ang1', 100, 100, 200, 0);
  ang1.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  ang1.exportAsync = async () => { asyncCalls1++; return makePng(100, 100); };
  imgObj.getBytesAsync = async () => {
    const b = await origBytes();
    pRect.x = 42;
    return b;
  };
  await assert.rejects(
    exportPackage(hAsync1.api, [fAsync1], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.diagnostics.some(d => d.code === 'export.stale-state'),
  );
  assert.equal(asyncCalls1, 0, 'mutation during Phase 1 must abort before exportAsync');

  // 5) Async mutation of candidate #2 during candidate #1 exportAsync -> export.stale-state, #2 not called
  const hAsync2 = makeHost(makePng(100, 100));
  const fAsync2 = make2000Frame(hAsync2);
  let callsA = 0, callsB = 0;
  const a2 = makeRect(hAsync2, fAsync2, 'A2', 100, 100, 0, 0);
  a2.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  const b2 = makeRect(hAsync2, fAsync2, 'B2', 100, 100, 200, 0);
  b2.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 0, g: 1, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  a2.exportAsync = async () => {
    callsA++;
    b2.x = 250; // mutate sibling candidate during async rasterization
    return makePng(100, 100);
  };
  b2.exportAsync = async () => { callsB++; return makePng(100, 100); };
  await assert.rejects(
    exportPackage(hAsync2.api, [fAsync2], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.diagnostics.some(d => d.code === 'export.stale-state'),
  );
  assert.equal(callsA, 1);
  assert.equal(callsB, 0, 'candidate #2 must not be exported after stale state');

  // 6) Async mutation of candidate #1 during its own exportAsync -> export.stale-state
  const hAsync3 = makeHost(makePng(100, 100));
  const fAsync3 = make2000Frame(hAsync3);
  const c3 = makeRect(hAsync3, fAsync3, 'C3', 100, 100, 0, 0);
  c3.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  c3.exportAsync = async () => {
    c3.name = 'RenamedMidFlight';
    return makePng(100, 100);
  };
  await assert.rejects(
    exportPackage(hAsync3.api, [fAsync3], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.diagnostics.some(d => d.code === 'export.stale-state'),
  );
});

test('R2 P1-2 Phase 2 CROP fallback runs unified safety audit (hidden child, blendMode, BACKGROUND_BLUR)', async () => {
  const photo = makePng(200, 200);
  const anisoMat: [[number, number, number], [number, number, number]] = [[1, 0, 0], [0, 1.5, 0]];

  // 1) Nested FRAME with incompatible CROP + hidden normal RECTANGLE
  const h1 = makeHost(photo);
  const f1 = make2000Frame(h1);
  const hash1 = h1.api.createImage(photo).hash;
  const nf1 = h1.api.createFrame();
  nf1.name = 'CropFrameWithHidden';
  nf1.resize(200, 200);
  nf1.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash1, imageTransform: anisoMat }];
  const hidden = makeRect(h1, nf1, 'HiddenRect', 80, 80, 10, 10);
  hidden.visible = false;
  hidden.fills = [solidPaint(0, 1, 0)];
  let calls1 = 0;
  nf1.exportAsync = async () => { calls1++; return photo; };
  f1.appendChild(nf1);

  for (const mode of ['off', 'apply'] as const) {
    await assert.rejects(
      exportPackage(h1.api, [f1], signal, undefined, { rasterFallback: mode }),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked);
        assert.equal(err.hasHardBlockers, true, `mode=${mode} must be hard blocker`);
        assert.ok(err.diagnostics.some(d => d.code === 'export.hidden-layer'), `expected export.hidden-layer, got ${err.diagnostics.map(d => d.code)}`);
        return true;
      },
    );
  }
  assert.equal(calls1, 0);

  // 2) Nested FRAME with incompatible CROP + MULTIPLY descendant
  const h2 = makeHost(photo);
  const f2 = make2000Frame(h2);
  const hash2 = h2.api.createImage(photo).hash;
  const nf2 = h2.api.createFrame();
  nf2.name = 'CropFrameWithBlend';
  nf2.resize(200, 200);
  nf2.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash2, imageTransform: anisoMat }];
  const mult = makeRect(h2, nf2, 'MultChild', 60, 60, 10, 10);
  mult.blendMode = 'MULTIPLY';
  mult.fills = [solidPaint(1, 0, 0)];
  let calls2 = 0;
  nf2.exportAsync = async () => { calls2++; return photo; };
  f2.appendChild(nf2);
  await assert.rejects(
    exportPackage(h2.api, [f2], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics.some(d => d.code === 'export.blend'),
  );
  assert.equal(calls2, 0);

  // 3) Control: nested FRAME with incompatible CROP + only visible compatible child succeeds via fallback
  const h3 = makeHost(photo);
  const f3 = make2000Frame(h3);
  const hash3 = h3.api.createImage(photo).hash;
  const nf3 = h3.api.createFrame();
  nf3.name = 'CropFrameClean';
  nf3.resize(200, 200);
  nf3.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash3, imageTransform: anisoMat }];
  const vis = makeRect(h3, nf3, 'VisibleChild', 60, 60, 10, 10);
  vis.fills = [solidPaint(0, 1, 0)];
  let calls3 = 0;
  nf3.exportAsync = async () => { calls3++; return photo; };
  f3.appendChild(nf3);
  const res3 = await exportPackage(h3.api, [f3], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(calls3, 1);
  assert.ok(res3.diagnostics.some(d => d.code === 'export.raster-fallback'));
});

test('R2 P1-3 FRAME stroke with mixed corner radii and cornerSmoothing matches fill geometry or falls back safely', async () => {
  // 1) Exact repro: nested FRAME 200x100, radii 0/20/30/40, solid fill, CENTER stroke 8px, clipsContent=false
  const h1 = makeHost();
  const root1 = make2000Frame(h1);
  const nf = h1.api.createFrame();
  nf.name = 'MixedCornerStrokeFrame';
  nf.resize(200, 100);
  nf.x = 50;
  nf.y = 60;
  nf.clipsContent = false;
  (nf as { cornerRadius: number | symbol }).cornerRadius = h1.api.mixed;
  Object.assign(nf, { topLeftRadius: 0, topRightRadius: 20, bottomRightRadius: 30, bottomLeftRadius: 40 });
  nf.fills = [solidPaint(0.1, 0.5, 0.9)];
  nf.strokes = [solidPaint(1, 0.2, 0.1)];
  nf.strokeWeight = 8;
  nf.strokeAlign = 'CENTER';
  root1.appendChild(nf);

  const res1 = await exportPackage(h1.api, [root1], signal);
  const group1 = decodeExchange(res1.bytes).value.documents[0].slides[0].nodes[0];
  assert.equal(group1.kind, 'group');
  const fill1 = group1.children[0];
  const stroke1 = group1.children[1];
  assert.equal(fill1.kind, 'vector');
  assert.equal(stroke1.kind, 'vector', 'mixed-corner FRAME stroke must be vector matching fill geometry');
  assert.equal(stroke1.vector.data, fill1.vector.data);
  assert.equal(stroke1.w, fill1.w);
  assert.equal(stroke1.h, fill1.h);
  assert.deepEqual(stroke1.transform, fill1.transform);

  // 2) Mixed-corner FRAME with exact INSIDE (8px, offset 4 <= 20) and OUTSIDE (8px, MITER)
  const h2 = makeHost();
  const root2 = make2000Frame(h2);
  for (const [align, x] of [['INSIDE', 0], ['OUTSIDE', 300]] as const) {
    const f = h2.api.createFrame();
    f.name = 'Mixed' + align;
    f.resize(200, 100);
    f.x = x;
    f.clipsContent = false;
    (f as { cornerRadius: number | symbol }).cornerRadius = h2.api.mixed;
    Object.assign(f, { topLeftRadius: 0, topRightRadius: 20, bottomRightRadius: 30, bottomLeftRadius: 40 });
    f.fills = [solidPaint(0.2, 0.6, 0.3)];
    f.strokes = [solidPaint(0, 0, 0)];
    f.strokeWeight = 8;
    f.strokeAlign = align;
    f.strokeJoin = 'MITER';
    root2.appendChild(f);
  }
  const res2 = await exportPackage(h2.api, [root2], signal);
  const nodes2 = decodeExchange(res2.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes2[0].children[1].kind, 'vector');
  assert.equal(nodes2[0].children[1].w, 192);
  assert.equal(nodes2[0].children[1].h, 92);
  assert.equal(nodes2[1].children[1].kind, 'vector');
  assert.equal(nodes2[1].children[1].w, 208);
  assert.equal(nodes2[1].children[1].h, 108);

  // 3) Inexact cases MUST NOT silently approximate -> fallback candidate export.stroke / export.vector
  const h3 = makeHost();
  const root3 = make2000Frame(h3);
  const inexactInside = h3.api.createFrame();
  inexactInside.name = 'InexactInside';
  inexactInside.resize(200, 100);
  (inexactInside as { cornerRadius: number | symbol }).cornerRadius = h3.api.mixed;
  Object.assign(inexactInside, { topLeftRadius: 4, topRightRadius: 20, bottomRightRadius: 30, bottomLeftRadius: 40 });
  inexactInside.fills = [solidPaint(0, 0, 1)];
  inexactInside.strokes = [solidPaint(1, 0, 0)];
  inexactInside.strokeWeight = 16; // offset 8 > topLeftRadius 4
  inexactInside.strokeAlign = 'INSIDE';
  root3.appendChild(inexactInside);
  await assert.rejects(exportPackage(h3.api, [root3], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.hasHardBlockers, false);
    assert.equal(err.fallbackCandidates[0].code, 'export.stroke');
    return true;
  });

  const h4 = makeHost();
  const root4 = make2000Frame(h4);
  const inexactOutside = h4.api.createFrame();
  inexactOutside.name = 'InexactOutsideRound';
  inexactOutside.resize(200, 100);
  (inexactOutside as { cornerRadius: number | symbol }).cornerRadius = h4.api.mixed;
  Object.assign(inexactOutside, { topLeftRadius: 0, topRightRadius: 20, bottomRightRadius: 30, bottomLeftRadius: 40 });
  inexactOutside.fills = [solidPaint(0, 0, 1)];
  inexactOutside.strokes = [solidPaint(1, 0, 0)];
  inexactOutside.strokeWeight = 8;
  inexactOutside.strokeAlign = 'OUTSIDE';
  inexactOutside.strokeJoin = 'ROUND';
  root4.appendChild(inexactOutside);
  await assert.rejects(exportPackage(h4.api, [root4], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.hasHardBlockers, false);
    assert.equal(err.fallbackCandidates[0].code, 'export.stroke');
    return true;
  });

  // 4) cornerSmoothing with fillGeometry + CENTER stroke -> both exact vector; without fillGeometry -> fallback
  const h5 = makeHost();
  const root5 = make2000Frame(h5);
  const smoothFrame = h5.api.createFrame();
  smoothFrame.name = 'SmoothFrameCenter';
  smoothFrame.resize(100, 100);
  smoothFrame.cornerRadius = 20;
  smoothFrame.cornerSmoothing = 0.6;
  smoothFrame.fills = [solidPaint(0.5, 0.5, 0.9)];
  smoothFrame.strokes = [solidPaint(0, 0, 0)];
  smoothFrame.strokeWeight = 4;
  smoothFrame.strokeAlign = 'CENTER';
  (smoothFrame as { fillGeometry?: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 20 0 L 80 0 C 92 0 100 8 100 20 L 100 80 C 100 92 92 100 80 100 L 20 100 C 8 100 0 92 0 80 L 0 20 C 0 8 8 0 20 0 Z' },
  ];
  root5.appendChild(smoothFrame);
  const res5 = await exportPackage(h5.api, [root5], signal);
  const g5 = decodeExchange(res5.bytes).value.documents[0].slides[0].nodes[0];
  assert.equal(g5.children[0].kind, 'vector');
  assert.equal(g5.children[1].kind, 'vector');
  assert.equal(g5.children[1].vector.data, g5.children[0].vector.data);

  // Root FRAME with mixed corners + fill + CENTER stroke
  const h6 = makeHost();
  const root6 = make2000Frame(h6);
  (root6 as { cornerRadius: number | symbol }).cornerRadius = h6.api.mixed;
  Object.assign(root6, { topLeftRadius: 0, topRightRadius: 20, bottomRightRadius: 30, bottomLeftRadius: 40 });
  root6.strokes = [solidPaint(1, 0, 0)];
  root6.strokeWeight = 8;
  root6.strokeAlign = 'CENTER';
  const res6 = await exportPackage(h6.api, [root6], signal);
  const n6 = decodeExchange(res6.bytes).value.documents[0].slides[0].nodes;
  assert.equal(n6[0].kind, 'vector');
  assert.equal(n6[1].kind, 'vector');
  assert.equal(n6[1].vector.data, n6[0].vector.data);
});

test('R2 P1-4 document limits enforced inside rasterized containers (text length, runs, cumulative text, depth, image)', async () => {
  const png = makePng(100, 100);

  // 1) Exact repro: nested TEXT 64,001 UTF-16 units inside opacity 0.5 overlapping group
  const h1 = makeHost(png);
  const f1 = make2000Frame(h1);
  const r1 = makeRect(h1, f1, 'BG', 200, 100, 0, 0);
  r1.fills = [solidPaint(0.2, 0.2, 0.2)];
  const t1 = h1.api.createText();
  t1.name = 'HugeText';
  t1.fontName = { family: 'Inter', style: 'Regular' };
  t1.characters = 'A'.repeat(EXCHANGE_LIMITS.textUnitsPerLayer + 1);
  t1.resize(180, 80);
  t1.fills = [solidPaint(1, 1, 1)];
  const g1 = h1.api.group([r1, t1], f1);
  g1.name = 'FadedHugeTextGroup';
  g1.opacity = 0.5;
  let calls1 = 0;
  g1.exportAsync = async () => { calls1++; return png; };

  for (const mode of ['off', 'apply'] as const) {
    await assert.rejects(
      exportPackage(h1.api, [f1], signal, undefined, { rasterFallback: mode }),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked);
        assert.equal(err.hasHardBlockers, true);
        assert.ok(err.diagnostics.some(d => d.code === 'export.text-size'), `expected export.text-size, got ${err.diagnostics.map(d => d.code)}`);
        return true;
      },
    );
  }
  assert.equal(calls1, 0);

  // 2) Nested TEXT with 4001 runs inside faded group
  const h2 = makeHost(png);
  const f2 = make2000Frame(h2);
  const r2 = makeRect(h2, f2, 'BG2', 200, 100, 0, 0);
  r2.fills = [solidPaint(0.2, 0.2, 0.2)];
  const t2 = h2.api.createText();
  t2.name = 'ManyRunsText';
  t2.fontName = { family: 'Inter', style: 'Regular' };
  t2.characters = 'a'.repeat(EXCHANGE_LIMITS.runsPerLayer + 1);
  t2.resize(180, 80);
  t2.fills = [solidPaint(1, 1, 1)];
  t2.getStyledTextSegments = () => Array.from({ length: EXCHANGE_LIMITS.runsPerLayer + 1 }, (_, i) => ({
    start: i, end: i + 1, fontName: { family: 'Inter', style: 'Regular' }, fontSize: 12,
    fills: [solidPaint(1, 1, 1)], lineHeight: { unit: 'AUTO' }, letterSpacing: { unit: 'PIXELS', value: 0 },
    textDecoration: 'NONE', textCase: 'ORIGINAL',
  })) as StyledTextSegment[];
  const g2 = h2.api.group([r2, t2], f2);
  g2.opacity = 0.5;
  let calls2 = 0;
  g2.exportAsync = async () => { calls2++; return png; };
  await assert.rejects(
    exportPackage(h2.api, [f2], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics.some(d => d.code === 'export.text-size'),
  );
  assert.equal(calls2, 0);

  // 3) Cumulative document textUnits > 512,000 across native texts + text inside faded group
  const h3 = makeHost(png);
  const f3 = make2000Frame(h3);
  for (let i = 0; i < 8; i++) {
    const nt = h3.api.createText();
    nt.name = 'Native' + i;
    nt.fontName = { family: 'Inter', style: 'Regular' };
    nt.characters = 'x'.repeat(EXCHANGE_LIMITS.textUnitsPerLayer);
    nt.resize(100, 40);
    nt.x = i * 10;
    nt.fills = [solidPaint(1, 1, 1)];
    f3.appendChild(nt);
  }
  const r3 = makeRect(h3, f3, 'BG3', 200, 100, 0, 100);
  r3.fills = [solidPaint(0.2, 0.2, 0.2)];
  const extraT = h3.api.createText();
  extraT.name = 'Extra1';
  extraT.fontName = { family: 'Inter', style: 'Regular' };
  extraT.characters = 'Z';
  extraT.resize(100, 40);
  extraT.y = 100;
  extraT.fills = [solidPaint(1, 1, 1)];
  const g3 = h3.api.group([r3, extraT], f3);
  g3.opacity = 0.5;
  let calls3 = 0;
  g3.exportAsync = async () => { calls3++; return png; };
  await assert.rejects(
    exportPackage(h3.api, [f3], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics.some(d => d.code === 'export.text-size'),
  );
  assert.equal(calls3, 0);

  // 4) Missing image on stroke inside faded group -> hard blocker export.image-missing
  const h4 = makeHost(png);
  const f4 = make2000Frame(h4);
  const r4a = makeRect(h4, f4, 'BadStrokeImg', 100, 100, 0, 0);
  r4a.fills = [solidPaint(0.2, 0.2, 0.2)];
  r4a.strokes = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: 'missing-hash' } as unknown as Paint];
  r4a.strokeWeight = 4;
  const r4b = makeRect(h4, f4, 'Overlap4', 100, 100, 20, 20);
  r4b.fills = [solidPaint(1, 0, 0)];
  const g4 = h4.api.group([r4a, r4b], f4);
  g4.opacity = 0.5;
  let calls4 = 0;
  g4.exportAsync = async () => { calls4++; return png; };
  await assert.rejects(
    exportPackage(h4.api, [f4], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics.some(d => d.code === 'export.image-missing'),
  );
  assert.equal(calls4, 0);

  // 5) Group depth > EXCHANGE_LIMITS.groupDepth (24) inside faded group respects ancestor depth
  const h5 = makeHost(png);
  const f5 = make2000Frame(h5);
  let parent: FrameNode | GroupNode = f5;
  for (let d = 0; d < 20; d++) {
    const inner = h5.api.createFrame();
    inner.name = 'D' + d;
    inner.resize(100, 100);
    parent.appendChild(inner);
    parent = inner;
  }
  const fA = makeRect(h5, parent, 'FA', 80, 80, 0, 0);
  fA.fills = [solidPaint(1, 0, 0)];
  const fB = makeRect(h5, parent, 'FB', 80, 80, 10, 10);
  fB.fills = [solidPaint(0, 1, 0)];
  const fadedDeep = h5.api.group([fA, fB], parent);
  fadedDeep.opacity = 0.5;
  let nested: GroupNode = fadedDeep;
  for (let d = 0; d < 6; d++) {
    const dummy = makeRect(h5, nested, 'Deep' + d, 20, 20, 0, 0);
    dummy.fills = [solidPaint(0, 0, 1)];
    nested = h5.api.group([dummy], nested);
  }
  let calls5 = 0;
  fadedDeep.exportAsync = async () => { calls5++; return png; };
  await assert.rejects(
    exportPackage(h5.api, [f5], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics.some(d => d.code === 'export.node-budget'),
  );
  assert.equal(calls5, 0);
});

test('R2 P2-1 overlapping raster fallback candidates deduplicate to ancestor with single exportAsync and pruned diagnostics', async () => {
  const photo = makePng(200, 200);
  const anisoMat: [[number, number, number], [number, number, number]] = [[1, 0, 0], [0, 1.5, 0]];
  const host = makeHost(photo);
  const frame = make2000Frame(host);
  const hash = host.api.createImage(photo).hash;

  const headline = host.api.createText();
  headline.name = 'NativeHeadline';
  headline.fontName = { family: 'Inter', style: 'Regular' };
  headline.characters = 'Keep editable';
  headline.textAutoResize = 'NONE';
  headline.resize(300, 50);
  headline.x = 500;
  headline.fills = [solidPaint(1, 1, 1)];
  frame.appendChild(headline);

  const parentFrame = host.api.createFrame();
  parentFrame.name = 'CropParent';
  parentFrame.resize(200, 200);
  parentFrame.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat }];
  let parentCalls = 0, childCalls = 0;
  parentFrame.exportAsync = async () => { parentCalls++; return photo; };

  const childAng = makeRect(host, parentFrame, 'AngularChild', 100, 100, 10, 10);
  childAng.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  childAng.exportAsync = async () => { childCalls++; return makePng(100, 100); };

  const warnText = host.api.createText();
  warnText.name = 'ChildWarnText';
  warnText.fontName = { family: 'Inter', style: 'Regular' };
  warnText.characters = 'Inside raster';
  warnText.textAutoResize = 'HEIGHT';
  warnText.resize(120, 40);
  warnText.y = 120;
  warnText.fills = [solidPaint(1, 1, 1)];
  parentFrame.appendChild(warnText);

  frame.appendChild(parentFrame);

  // off mode: exactly 1 candidate (CropParent) and 1 diagnostic (export.crop)
  await assert.rejects(exportPackage(host.api, [frame], signal), (err: unknown) => {
    assert.ok(err instanceof ExportBlocked);
    assert.equal(err.hasHardBlockers, false);
    assert.equal(err.fallbackCandidates.length, 1, 'must deduplicate overlapping parent & child candidates');
    assert.equal(err.fallbackCandidates[0].nodeId, parentFrame.id);
    assert.equal(err.fallbackCandidates[0].losesTextEditability, true);
    assert.equal(err.diagnostics.length, 1, 'must prune child fallback diagnostics');
    assert.equal(err.diagnostics[0].code, 'export.crop');
    return true;
  });
  assert.equal(parentCalls, 0);
  assert.equal(childCalls, 0);

  // apply mode: ONLY parentFrame exportAsync called once, stale child text.fixed-box warning pruned
  const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(parentCalls, 1);
  assert.equal(childCalls, 0, 'subsumed child must never be rasterized');
  assert.equal(res.diagnostics.some(d => d.code === 'text.fixed-box'), false, 'stale child warning must be pruned');
  const nodes = decodeExchange(res.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].kind, 'text');
  assert.equal(nodes[0].text.value, 'Keep editable');
  assert.equal(nodes[1].name, 'CropParent');
  assert.equal(res.diagnostics.filter(d => d.code === 'export.raster-fallback').length, 1);
});

test('R2 P2-2 gradientInBox LINEAR re-anchoring preserves scalar field in physical pixels', async () => {
  // Exact reproduction from review
  const input = {
    mode: 'LINEAR' as const,
    opacity: 1,
    start: [15, -1.5] as [number, number],
    end: [15.01, -1.4] as [number, number],
    stops: [
      { position: 0, color: '#ff0000', opacity: 1 },
      { position: 1, color: '#0000ff', opacity: 1 },
    ],
  };
  const out = gradientInBox(input, 100, 100, 1, 10, 0, 0, '/test');
  const origPx = { start: [input.start[0] * 100, input.start[1] * 100] as [number, number], end: [input.end[0] * 100, input.end[1] * 100] as [number, number] };
  for (const [px, py] of [[0, 0], [1, 0], [0, 10], [1, 10], [0.5, 5]]) {
    const tBefore = linearParam(origPx, 1, 1, px, py);
    const tAfter = linearParam(out, 1, 10, px, py);
    assert.ok(Math.abs(tAfter - tBefore) < 1e-6, `at (${px}, ${py}): before=${tBefore}, after=${tAfter}`);
  }

  // Truly unrecoverable gradient still throws export.gradient-transform
  assert.throws(
    () => gradientInBox(
      { ...input, start: [100, 0], end: [100.00001, 0] },
      100, 100, 1, 10, 0, 0, '/bad',
    ),
    (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'export.gradient-transform',
  );

  // Full exportPackage on narrow shifted off-center non-square VECTOR
  const host = makeHost();
  const frame = make2000Frame(host);
  const vec = host.api.createVector();
  vec.name = 'NarrowShiftLinear';
  vec.resize(100, 100);
  const dx = 1, dy = 10;
  const invLenSq = 1 / (dx * dx + dy * dy);
  const a = dx * invLenSq, b = dy * invLenSq;
  const sx = 1500, sy = -150;
  vec.fills = [{
    type: 'GRADIENT_LINEAR', opacity: 1,
    gradientTransform: [[a * 100, b * 100, -(a * sx + b * sy)], [-b * 100, a * 100, 0.5 + (b * sx - a * sy)]],
    gradientStops: [
      { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
      { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
    ],
  }];
  // Narrow 1x10 shifted box inside 100x100
  vec.vectorNetwork = {
    vertices: [{ x: 20, y: 30 }, { x: 21, y: 30 }, { x: 21, y: 40 }, { x: 20, y: 40 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
  };
  frame.appendChild(vec);
  const res = await exportPackage(host.api, [frame], signal);
  const n = decodeExchange(res.bytes).value.documents[0].slides[0].nodes[0];
  assert.equal(n.kind, 'vector');
  assert.equal(n.w, 1);
  assert.equal(n.h, 10);
  // Check gradient field matches original (shifted by dx=20, dy=30)
  for (const [lx, ly] of [[0, 0], [1, 0], [0, 10], [1, 10], [0.5, 5]]) {
    const tActual = linearParam(n.gradient, 1, 10, lx, ly);
    const tExpected = linearParam({ start: [15 - 0.2, -1.5 - 0.3], end: [15.01 - 0.2, -1.4 - 0.3] }, 100, 100, lx, ly);
    assert.ok(Math.abs(tActual - tExpected) < 1e-3, `vector at (${lx}, ${ly}): expected=${tExpected}, actual=${tActual}`);
  }
});

test('R2 P2-3 early & incremental cumulative resource limits (6x 4096x2048 distinct vs dedup, pre-estimate, cancel)', async () => {
  const makeBigPng = (w: number, h: number, seed: number) => {
    const raw = new PNG({ width: w, height: h });
    raw.data[0] = seed & 255;
    raw.data[1] = (seed >> 8) & 255;
    raw.data[2] = 42;
    raw.data[3] = 255;
    return new Uint8Array(PNG.sync.write(raw, { deflateLevel: 1 }));
  };
  const sharedBig = makeBigPng(4096, 2048, 1);

  // 1) Exact repro: 6 independent 4096x2048 candidates returning DISTINCT PNGs -> stops BEFORE 6th exportAsync
  const h1 = makeHost(sharedBig);
  const f1 = make2000Frame(h1);
  let calls1 = 0;
  for (let i = 0; i < 6; i++) {
    const r = makeRect(h1, f1, 'Big' + i, 4096, 2048, i * 10, 0);
    r.fills = [{
      type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
    }];
    r.exportAsync = async () => { calls1++; return makeBigPng(4096, 2048, i + 10); };
  }
  await assert.rejects(
    exportPackage(h1.api, [f1], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.diagnostics.some(d => d.code === 'export.asset-budget'),
  );
  assert.ok(calls1 < 6, `must abort before 6th exportAsync, got ${calls1}`);
  assert.equal(calls1, 5, '5th distinct 4096x2048 crosses totalImagePixels (41.9M > 33.5M); 6th must not run');

  // 2) Distinct-size pre-estimate overflow (5 candidates with distinct dims) -> 0 exportAsync in BOTH off and apply
  const h2 = makeHost(sharedBig);
  const f2 = make2000Frame(h2);
  let calls2 = 0;
  for (let i = 0; i < 5; i++) {
    const r = makeRect(h2, f2, 'Distinct' + i, 4096 - i, 2048, 0, 0);
    r.fills = [{
      type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
    }];
    r.exportAsync = async () => { calls2++; return sharedBig; };
  }
  for (const mode of ['off', 'apply'] as const) {
    await assert.rejects(
      exportPackage(h2.api, [f2], signal, undefined, { rasterFallback: mode }),
      (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics.some(d => d.code === 'export.asset-budget'),
    );
  }
  assert.equal(calls2, 0, 'proven distinct-size overflow must fail with 0 exportAsync calls');

  // 3) Referenced pixel pre-estimate overflow (9 identical 4096x2048 -> 75.5M > 67.1M) -> 0 exportAsync
  const h3 = makeHost(sharedBig);
  const f3 = make2000Frame(h3);
  let calls3 = 0;
  for (let i = 0; i < 9; i++) {
    const r = makeRect(h3, f3, 'RefOver' + i, 4096, 2048, 0, 0);
    r.fills = [{
      type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
    }];
    r.exportAsync = async () => { calls3++; return sharedBig; };
  }
  await assert.rejects(
    exportPackage(h3.api, [f3], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics.some(d => d.code === 'export.asset-budget'),
  );
  assert.equal(calls3, 0, 'referenced pixel pre-estimate overflow must fail with 0 exportAsync calls');

  // 4) Deduplication non-regression: 6 identical 4096x2048 returning identical bytes -> SUCCEEDS (1 unique asset, 6 refs)
  const h4 = makeHost(sharedBig);
  const f4 = make2000Frame(h4);
  let calls4 = 0;
  for (let i = 0; i < 6; i++) {
    const r = makeRect(h4, f4, 'Dedup' + i, 4096, 2048, 0, 0);
    r.fills = [{
      type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
    }];
    r.exportAsync = async () => { calls4++; return sharedBig; };
  }
  const res4 = await exportPackage(h4.api, [f4], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(calls4, 6);
  const dec4 = decodeExchange(res4.bytes);
  assert.equal(dec4.value.assets.length, 1, 'identical PNGs must deduplicate to 1 asset');
  assert.equal(dec4.value.documents[0].slides[0].nodes.length, 6);

  // 5) Cancellation mid-Phase-3 stops remaining exportAsync calls
  const h5 = makeHost(sharedBig);
  const f5 = make2000Frame(h5);
  const cancelSig = { aborted: false };
  let calls5 = 0;
  for (let i = 0; i < 3; i++) {
    const r = makeRect(h5, f5, 'Cancel' + i, 100, 100, i * 10, 0);
    r.fills = [{
      type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
    }];
    r.exportAsync = async () => {
      calls5++;
      if (calls5 === 1) cancelSig.aborted = true;
      return makePng(100, 100);
    };
  }
  await assert.rejects(
    exportPackage(h5.api, [f5], cancelSig, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'operation.cancelled',
  );
  assert.equal(calls5, 1, 'cancelled export must stop immediately');
});

test('R2 Helium review fixes: readLists failure runsPerLayer, INSIDE mixed-corner joins, subpixel-origin dedup', async () => {
  const png = makePng(100, 100);

  // Finding #1 (P1): TEXT inside faded group with 2500 styled runs + 2000 list paragraphs where readLists throws export.unsupported (listSpacing != 0)
  const h1 = makeHost(png);
  const f1 = make2000Frame(h1);
  const bg1 = makeRect(h1, f1, 'BG', 200, 100, 0, 0);
  bg1.fills = [solidPaint(0.1, 0.1, 0.1)];
  const t1 = h1.api.createText();
  t1.name = 'ListRunsBypass';
  t1.fontName = { family: 'Inter', style: 'Regular' };
  t1.characters = Array.from({ length: 2000 }, (_, i) => 'a' + (i % 10)).join('\n');
  t1.resize(180, 80);
  t1.fills = [solidPaint(1, 1, 1)];
  t1.listRanges = [{ start: 0, end: t1.characters.length, listOptions: { type: 'UNORDERED' }, listSpacing: 4, indentation: 1 }];
  const origSegs = t1.getStyledTextSegments.bind(t1);
  t1.getStyledTextSegments = (fields: readonly string[]) => {
    if (fields.length === 1 && fields[0] === 'listOptions') return origSegs(fields);
    return Array.from({ length: 2500 }, (_, i) => ({
      start: i, end: i + 1, fontName: { family: 'Inter', style: 'Regular' }, fontSize: 12,
      fills: [solidPaint(1, 1, 1)], lineHeight: { unit: 'AUTO' }, letterSpacing: { unit: 'PIXELS', value: 0 },
      textDecoration: 'NONE', textCase: 'ORIGINAL', listOptions: { type: 'UNORDERED' }, indentation: 1,
    })) as StyledTextSegment[];
  };
  const g1 = h1.api.group([bg1, t1], f1);
  g1.opacity = 0.5;
  let calls1 = 0;
  g1.exportAsync = async () => { calls1++; return png; };
  await assert.rejects(
    exportPackage(h1.api, [f1], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics.some(d => d.code === 'export.text-size'),
  );
  assert.equal(calls1, 0, 'runsPerLayer bypass via readLists failure must be blocked before exportAsync');

  // Finding #2 (P2): INSIDE stroke on mixed-corner FRAME with r=0 & ROUND join, and r=offset & MITER join
  for (const [label, tl, join] of [
    ['InsideSharpRound', 0, 'ROUND'],
    ['InsideTangentMiter', 4, 'MITER'],
  ] as const) {
    const h2 = makeHost(png);
    const f2 = make2000Frame(h2);
    const nf = h2.api.createFrame();
    nf.name = label;
    nf.resize(200, 100);
    (nf as { cornerRadius: number | symbol }).cornerRadius = h2.api.mixed;
    Object.assign(nf, { topLeftRadius: tl, topRightRadius: 20, bottomRightRadius: 30, bottomLeftRadius: 40 });
    nf.fills = [solidPaint(0.2, 0.4, 0.8)];
    nf.strokes = [solidPaint(1, 0, 0)];
    nf.strokeWeight = 8; // offset = 4
    nf.strokeAlign = 'INSIDE';
    nf.strokeJoin = join;
    f2.appendChild(nf);
    await assert.rejects(exportPackage(h2.api, [f2], signal), (err: unknown) => {
      assert.ok(err instanceof ExportBlocked, `${label} must fall back`);
      assert.equal(err.hasHardBlockers, false);
      assert.equal(err.fallbackCandidates[0].code, 'export.stroke');
      return true;
    });
  }

  // Finding #3 (P2): subpixel origin (x=0.4, width=100.7) spans 102px; must dedup against 102x100 PNG at budget edge (128 assets)
  const makeBigPng = (w: number, h: number, seed: number) => {
    const raw = new PNG({ width: w, height: h });
    raw.data[0] = seed & 255;
    raw.data[1] = 20;
    raw.data[2] = 40;
    raw.data[3] = 255;
    return new Uint8Array(PNG.sync.write(raw, { deflateLevel: 1 }));
  };
  const shared102 = makeBigPng(102, 100, 7);
  const h3b = makeHost(shared102);
  const f3b = make2000Frame(h3b);
  // 127 distinct 10x10 native assets
  for (let i = 0; i < 127; i++) {
    const b = makeBigPng(10, 10, i + 1);
    const hash = h3b.api.createImage(b).hash;
    const p = makeRect(h3b, f3b, 'Small_' + i, 10, 10, (i % 20) * 12, Math.floor(i / 20) * 12);
    p.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  }
  // 128th native asset is 102x100
  const hash102 = h3b.api.createImage(shared102).hash;
  const n102 = makeRect(h3b, f3b, 'Native102', 102, 100, 0, 200);
  n102.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash102 }];
  // Subpixel fallback node: x=0.4, w=100.7 -> spans [0..102) => 102x100, matching shared102!
  const sub = makeRect(h3b, f3b, 'SubpixelDedup', 100.7, 100, 0.4, 400);
  sub.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1, gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }],
  }];
  let subCalls = 0;
  sub.exportAsync = async () => { subCalls++; return shared102; };
  const res3b = await exportPackage(h3b.api, [f3b], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(subCalls, 1, 'subpixel-origin fallback matching existing 102x100 asset must not be falsely blocked');
  assert.equal(decodeExchange(res3b.bytes).value.assets.length, 128);
});
