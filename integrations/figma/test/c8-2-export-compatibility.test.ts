import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { cropTransform } from '../../../src/exchange/image-crop.mjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { planKartochnayaImport, stageKartochnayaDocuments } from '../../../src/exchange/adapters/kartochnaya-import.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { decodeRaster } from '../src/raster.ts';
import { exportPackage, ExportBlocked } from '../src/export.ts';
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
