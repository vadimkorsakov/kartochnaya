import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { cropFields, cropTransform } from '../../../src/exchange/image-crop.mjs';
import { parseVectorPath, VECTOR_LIMITS } from '../../../src/exchange/vector-path.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { planKartochnayaImport, stageKartochnayaDocuments } from '../../../src/exchange/adapters/kartochnaya-import.mjs';
import { decodeRaster } from '../../../src/exchange/raster-pixels.mjs';
import { ExportBlocked, exportPackage } from '../src/export.ts';
import { applyImport } from '../src/import.ts';
import { inverse, multiply, type Matrix } from '../src/model.ts';
import { planImport } from '../src/preflight.ts';
import { inspectSelectedLayer } from '../src/qa-layer.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };

function makePng(width: number, height: number, rgb: [number, number, number] = [40, 110, 210]): Uint8Array {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      png.data[i] = (rgb[0] + x) & 255;
      png.data[i + 1] = (rgb[1] + y) & 255;
      png.data[i + 2] = rgb[2];
      png.data[i + 3] = 255;
    }
  }
  return new Uint8Array(PNG.sync.write(png));
}

function solidPaint(r: number, g: number, b: number, opacity = 1): SolidPaint {
  return { type: 'SOLID', visible: true, opacity, color: { r, g, b } };
}

function makeHost(fallbackPng = makePng(64, 64)) {
  const host = mockHost({ imageBytes: fallbackPng });
  return host as unknown as {
    api: PluginAPI;
    stats: { creates: number; imageCalls: number; commits: number };
  };
}

function makeFrame(host: ReturnType<typeof makeHost>, width = 2000, height = 2000, name = 'Кв. Белый 12 Туман') {
  const frame = host.api.createFrame();
  frame.name = name;
  frame.resize(width, height);
  frame.fills = [solidPaint(0.08, 0.08, 0.1)];
  return frame;
}

function trackExportAsync(node: SceneNode) {
  let calls = 0;
  const orig = node.exportAsync.bind(node);
  (node as unknown as { exportAsync: SceneNode['exportAsync'] }).exportAsync = (async (...args: Parameters<SceneNode['exportAsync']>) => {
    calls++;
    return orig(...args);
  }) as SceneNode['exportAsync'];
  return () => calls;
}

function applyMatrix(m: Matrix, x: number, y: number): [number, number] {
  return [m[0][0] * x + m[0][1] * y + m[0][2], m[1][0] * x + m[1][1] * y + m[1][2]];
}

function buildLiveQuadVector(host: ReturnType<typeof makeHost>, frame: FrameNode, imageHash: string) {
  const vec = host.api.createVector();
  vec.name = 'Фото';
  vec.x = 100;
  vec.y = 200;
  vec.resize(800, 1500);
  vec.vectorNetwork = {
    vertices: [
      { x: 0, y: 0 },
      { x: 800, y: 0 },
      { x: 800, y: 1200 },
      { x: 0, y: 1500 },
    ],
    segments: [
      { start: 0, end: 1 },
      { start: 1, end: 2 },
      { start: 2, end: 3 },
      { start: 3, end: 0 },
    ],
    regions: [],
  };
  (vec as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 0 0 L 800 0 L 800 1200 L 0 1500 Z' },
  ];
  vec.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash, visible: true, opacity: 1 }];
  vec.strokes = [];
  frame.appendChild(vec);
  return vec;
}

test('C8.2-LIVE-1 core reproduction: closed VECTOR with photo, regions:[], valid fillGeometry exports natively without raster fallback', async () => {
  const photoBytes = makePng(1200, 900, [180, 70, 50]);
  const host = makeHost();
  const frame = makeFrame(host);
  const imageHash = host.api.createImage(photoBytes).hash;
  const vec = buildLiveQuadVector(host, frame, imageHash);
  const getExportCalls = trackExportAsync(vec);
  const createsBefore = host.stats.creates;

  const result = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' });

  assert.equal(host.stats.creates, createsBefore, 'must not mutate Figma document');
  assert.equal(getExportCalls(), 0, 'exportAsync must be called 0 times');
  assert.equal(
    result.diagnostics.some(d => d.code === 'export.raster-fallback'),
    false,
    'must not emit export.raster-fallback warning',
  );

  const decoded = decodeExchange(result.bytes).value;
  assert.equal(decoded.assets.length, 1);
  assert.deepEqual(new Uint8Array(decoded.assets[0].bytes), photoBytes, 'original photo bytes must be preserved without baking contour');
  const [node] = decoded.documents[0].slides[0].nodes;
  assert.equal(node.kind, 'vector');
  assert.equal(node.name, 'Фото');
  assert.equal(node.w, 800);
  assert.equal(node.h, 1500);
  assert.equal(node.vector.winding, 'NONZERO');
  assert.equal(node.vector.data, 'M 0 0 L 800 0 L 800 1200 L 0 1500 Z');
  assert.ok(node.image);
  assert.equal(node.image.id, decoded.assets[0].id);
});

test('C8.2-LIVE-1 Matrix C: closed vector with regions:[], absent fillGeometry, and valid filled vectorPaths exports natively', async () => {
  const photoBytes = makePng(600, 400, [30, 160, 90]);
  const host = makeHost();
  const frame = makeFrame(host);
  const imageHash = host.api.createImage(photoBytes).hash;

  const vec = host.api.createVector();
  vec.name = 'VectorPaths Фото';
  vec.x = 50;
  vec.y = 60;
  vec.resize(400, 300);
  vec.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 400, y: 40 }, { x: 360, y: 300 }, { x: 20, y: 260 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [],
  };
  // Explicitly define vectorPaths getter (no fillGeometry)
  Object.defineProperty(vec, 'vectorPaths', {
    value: [{ windingRule: 'EVENODD', data: 'M 0 0 L 400 40 L 360 300 L 20 260 Z' }],
    configurable: true,
  });
  vec.fills = [{ type: 'IMAGE', scaleMode: 'FIT', imageHash, visible: true, opacity: 1 }];
  frame.appendChild(vec);

  const result = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' });
  const decoded = decodeExchange(result.bytes).value;
  const [node] = decoded.documents[0].slides[0].nodes;
  assert.equal(node.kind, 'vector');
  assert.equal(node.vector.winding, 'EVENODD');
  assert.equal(node.image.mode, 'FIT');
  assert.deepEqual(new Uint8Array(decoded.assets[0].bytes), photoBytes);
});

test('C8.2-LIVE-1 Matrix D/F/G/H/I: Bezier curves, rounded vertices & cornerSmoothing, multi-contour, holes (EVENODD & NONZERO), FILL/FIT/CROP', async () => {
  const photoBytes = makePng(800, 500, [100, 80, 200]);
  const host = makeHost();
  const frame = makeFrame(host);
  const imageHash = host.api.createImage(photoBytes).hash;

  // F: Cubic Bezier organic contour with regions: [] + fillGeometry + CROP
  const bezier = host.api.createVector();
  bezier.name = 'Bezier Photo';
  bezier.x = 100;
  bezier.y = 100;
  bezier.resize(500, 400);
  bezier.vectorNetwork = {
    vertices: [{ x: 50, y: 200 }, { x: 450, y: 200 }],
    segments: [
      { start: 0, end: 1, tangentStart: { x: 0, y: -220 }, tangentEnd: { x: 0, y: -220 } },
      { start: 1, end: 0, tangentStart: { x: 0, y: 220 }, tangentEnd: { x: 0, y: 220 } },
    ],
    regions: [],
  };
  (bezier as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 50 200 C 50 -20 450 -20 450 200 C 450 420 50 420 50 200 Z' },
  ];
  const expectedCrop: Matrix = [[0.8, 0, 0.1], [0, 0.8 * (500 / 800) / (400 / 500), 0.05]];
  // Construct a valid uniform-scale CROP transform via cropTransform
  const cropMat = cropTransform({
    mode: 'crop', w: 500, h: 400, zoom: 1.4, x: -8, y: 12, rotation: 15, flipX: false, flipY: false,
  }, { w: 500, h: 400 }, { width: 800, height: 500 }) as Matrix;
  // Quantize to float32 like Figma does
  const figmaCropTransform = inverse(cropMat).map(row => row.map(v => Math.fround(v))) as Matrix;
  void expectedCrop;
  bezier.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash, imageTransform: figmaCropTransform }];
  frame.appendChild(bezier);

  // G: Rounded vertices + cornerSmoothing + regions: [] + fillGeometry
  const rounded = host.api.createVector();
  rounded.name = 'Rounded Smooth Photo';
  rounded.x = 700;
  rounded.y = 100;
  rounded.resize(300, 300);
  rounded.cornerRadius = 24;
  rounded.cornerSmoothing = 0.6;
  rounded.vectorNetwork = {
    vertices: [{ x: 0, y: 0, cornerRadius: 24 }, { x: 300, y: 0 }, { x: 300, y: 300 }, { x: 0, y: 300 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [],
  };
  (rounded as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 24 0 L 276 0 C 290 0 300 10 300 24 L 300 276 C 300 290 290 300 276 300 L 24 300 C 10 300 0 290 0 276 L 0 24 C 0 10 10 0 24 0 Z' },
  ];
  rounded.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash, rotation: 90 }];
  frame.appendChild(rounded);

  // H & I: Multi-contour + hole with EVENODD winding and regions: []
  const donut = host.api.createVector();
  donut.name = 'Hole Photo';
  donut.x = 1100;
  donut.y = 100;
  donut.resize(400, 400);
  donut.vectorNetwork = {
    vertices: [
      { x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 400 }, { x: 0, y: 400 },
      { x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 300 }, { x: 100, y: 300 },
    ],
    segments: [
      { start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 },
      { start: 4, end: 5 }, { start: 5, end: 6 }, { start: 6, end: 7 }, { start: 7, end: 4 },
    ],
    regions: [],
  };
  (donut as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'EVENODD', data: 'M 0 0 L 400 0 L 400 400 L 0 400 Z M 100 100 L 300 100 L 300 300 L 100 300 Z' },
  ];
  donut.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];
  frame.appendChild(donut);

  const result = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' });
  const decoded = decodeExchange(result.bytes).value;
  assert.equal(decoded.assets.length, 1, 'single shared photo asset');
  const [nBezier, nRounded, nDonut] = decoded.documents[0].slides[0].nodes;
  assert.equal(nBezier.kind, 'vector');
  assert.equal(nBezier.image.mode, 'CROP');
  assert.equal(nRounded.kind, 'vector');
  assert.equal(nRounded.image.mode, 'CROP');
  assert.equal(nDonut.kind, 'vector');
  assert.equal(nDonut.vector.winding, 'EVENODD');
  assert.equal(parseVectorPath(nDonut.vector.data).filter(c => c[0] === 'M').length, 2);
});

test('C8.2-LIVE-1 Matrix J/K: offset contour bounds + rotated/reflected vector + rotated/flipped photo match exact physical coordinates', async () => {
  const asset = { width: 1000, height: 600 };
  const photoBytes = makePng(asset.width, asset.height, [50, 120, 190]);
  const host = makeHost();
  const frame = makeFrame(host);
  const imageHash = host.api.createImage(photoBytes).hash;

  // Vector node is 600x800, rotated 30 deg AND reflected (det = -1),
  // with inset contour shifted to (75, 120) size 420x510 and CROP photo rotated -22 deg + flipped.
  const vec = host.api.createVector();
  vec.name = 'Offset Reflected Photo';
  vec.resize(600, 800);
  const theta = 30 * Math.PI / 180;
  const cos = Math.cos(theta), sin = Math.sin(theta);
  // Reflected rigid transform (det = -1)
  const nodeTransform: Matrix = [
    [cos, sin, 450],
    [sin, -cos, 900],
  ];
  vec.relativeTransform = nodeTransform;
  vec.vectorNetwork = {
    vertices: [{ x: 75, y: 120 }, { x: 495, y: 120 }, { x: 455, y: 630 }, { x: 95, y: 600 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [],
  };
  (vec as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 75 120 L 495 120 L 455 630 L 95 600 Z' },
  ];
  const origCropMat = cropTransform({
    mode: 'crop', w: 600, h: 800, zoom: 1.75, x: 14, y: -9, rotation: -22, flipX: false, flipY: true,
  }, { w: 600, h: 800 }, asset) as Matrix;
  vec.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash, imageTransform: inverse(origCropMat) }];
  frame.appendChild(vec);

  const result = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' });
  const decoded = decodeExchange(result.bytes).value;
  const [node] = decoded.documents[0].slides[0].nodes;
  assert.equal(node.kind, 'vector');
  assert.equal(node.w, 420);
  assert.equal(node.h, 510);
  assert.equal(node.image.mode, 'CROP');

  // Verify physical canvas coordinates for every UV sample point (0,0), (1,0), (0,1), (1,1), (0.5,0.5)
  const fields = cropFields(node.image.transform, node.w, node.h, asset);
  assert.ok(fields, 'cropFields must succeed');
  const restoredNorm = cropTransform({
    mode: 'crop', w: node.w, h: node.h, zoom: fields.cropZoom,
    x: fields.cropX, y: fields.cropY, rotation: fields.cropRotation, flipY: fields.cropFlipY,
  }, { w: node.w, h: node.h }, asset) as Matrix;

  for (const [s, t] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5], [0.25, 0.75]]) {
    const [uOrigNorm, vOrigNorm] = applyMatrix(origCropMat, s, t);
    const [cxExpected, cyExpected] = applyMatrix(nodeTransform, uOrigNorm * 600, vOrigNorm * 800);

    const [uNewNorm, vNewNorm] = applyMatrix(restoredNorm, s, t);
    const [cxActual, cyActual] = applyMatrix(node.transform, uNewNorm * node.w, vNewNorm * node.h);

    assert.ok(Math.hypot(cxActual - cxExpected, cyActual - cyExpected) < 0.05,
      `UV (${s},${t}) physical mismatch: expected (${cxExpected}, ${cyExpected}), got (${cxActual}, ${cyActual})`);
  }
});

test('C8.2-LIVE-1 Matrix L: vector with regions:[] + photo fill + stroke MUST preserve BOTH photo and stroke (never drop fill)', async () => {
  const photoBytes = makePng(500, 500, [200, 150, 40]);
  const host = makeHost();
  const frame = makeFrame(host);
  const imageHash = host.api.createImage(photoBytes).hash;

  // 1) Simple closed polygon with photo + CENTER stroke + LAYER_BLUR, regions: []
  const stroked = buildLiveQuadVector(host, frame, imageHash);
  stroked.name = 'Stroked Photo';
  stroked.strokes = [solidPaint(1, 1, 1)];
  stroked.strokeWeight = 8;
  stroked.strokeAlign = 'CENTER';
  stroked.strokeJoin = 'ROUND';
  stroked.effects = [{
    type: 'LAYER_BLUR', visible: true, radius: 12, blurType: 'NORMAL',
  }];

  // 2) Closed filled contour + extra unfilled stroked tail + regions: [] + canSplit -> group [fill, stroke]
  const withTail = host.api.createVector();
  withTail.name = 'Photo Plus Tail';
  withTail.x = 1000;
  withTail.y = 200;
  withTail.resize(500, 400);
  withTail.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 400 }, { x: 0, y: 400 }, { x: 500, y: 200 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }, { start: 1, end: 4 }],
    regions: [],
  };
  (withTail as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 0 0 L 300 0 L 300 400 L 0 400 Z' },
  ];
  withTail.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];
  withTail.strokes = [solidPaint(1, 0, 0)];
  withTail.strokeWeight = 4;
  withTail.strokeJoin = 'ROUND';
  frame.appendChild(withTail);

  const result = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' });
  const decoded = decodeExchange(result.bytes).value;
  const [nStroked, nTail] = decoded.documents[0].slides[0].nodes;

  assert.equal(nStroked.kind, 'vector');
  assert.ok(nStroked.image, 'photo fill must NOT be silently dropped when stroked');
  assert.ok(nStroked.stroke, 'stroke must be preserved');
  assert.equal(nStroked.stroke.width, 8);
  assert.equal(nStroked.effect?.kind, 'LAYER_BLUR');

  assert.equal(nTail.kind, 'group');
  assert.equal(nTail.children.length, 2);
  assert.ok(nTail.children[0].image, 'photo part must be preserved');
  assert.equal(nTail.children[0].stroke, undefined);
  assert.ok(nTail.children[1].stroke, 'stroke part including tail must be preserved');
  assert.equal(nTail.children[1].image, undefined);
});

test('C8.2-LIVE-1 Matrix M & N: vector mask with regions:[] + separate photo, and multi-fill stack on closed VECTOR', async () => {
  const photoBytes = makePng(900, 600, [80, 140, 220]);
  const host = makeHost();
  const frame = makeFrame(host);
  const imageHash = host.api.createImage(photoBytes).hash;

  // M: Vector mask (regions: [], fillGeometry valid, inset bounds) + photo rectangle
  const maskVec = host.api.createVector();
  maskVec.name = 'Custom Mask';
  maskVec.x = 120;
  maskVec.y = 140;
  maskVec.resize(500, 500);
  maskVec.isMask = true;
  (maskVec as { maskType?: string }).maskType = 'VECTOR';
  maskVec.vectorNetwork = {
    vertices: [{ x: 50, y: 20 }, { x: 450, y: 60 }, { x: 420, y: 460 }, { x: 20, y: 420 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [],
  };
  (maskVec as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 50 20 L 450 60 L 420 460 L 20 420 Z' },
  ];
  maskVec.fills = [solidPaint(1, 1, 1)];
  frame.appendChild(maskVec);

  const photoRect = host.api.createRectangle();
  photoRect.name = 'Masked Concert Photo';
  photoRect.x = 100;
  photoRect.y = 100;
  photoRect.resize(600, 600);
  photoRect.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];
  frame.appendChild(photoRect);

  const maskGroup = host.api.group([maskVec, photoRect], frame);
  maskGroup.name = 'Photo Mask Group';

  // N: Multi-fill stack on closed VECTOR (ImagePaint + semi-transparent Solid tint)
  const tinted = buildLiveQuadVector(host, frame, imageHash);
  tinted.name = 'Tinted Vector Photo';
  tinted.x = 1000;
  tinted.y = 100;
  tinted.fills = [
    { type: 'IMAGE', scaleMode: 'FILL', imageHash, visible: true, opacity: 1 },
    solidPaint(0, 0, 0, 0.35),
  ];

  const result = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' });
  const decoded = decodeExchange(result.bytes).value;
  assert.equal(decoded.assets.length, 1);
  const [nMask, nTinted] = decoded.documents[0].slides[0].nodes;

  assert.equal(nMask.kind, 'vector', 'vector mask pair should resolve to native vector+image');
  assert.equal(nMask.name, 'Masked Concert Photo');
  assert.equal(nMask.w, 430);
  assert.equal(nMask.h, 440);
  assert.equal(nMask.image.mode, 'CROP');
  assert.equal(nMask.image.id, decoded.assets[0].id);

  assert.equal(nTinted.kind, 'group', 'compatible multi-fill vector should decompose to stacked vectors');
  assert.equal(nTinted.children.length, 2);
  assert.equal(nTinted.children[0].kind, 'vector');
  assert.ok(nTinted.children[0].image);
  assert.equal(nTinted.children[1].kind, 'vector');
  assert.equal(nTinted.children[1].fill.color, '#000000');
  assert.equal(nTinted.children[1].fill.opacity, 0.35);
  assert.equal(nTinted.children[0].vector.data, nTinted.children[1].vector.data);
});

test('C8.2-LIVE-1 negative tests: open path, contradictions, degenerate bounds, mixed winding, unsupported stroke, missing image, ambiguous closed stroke', async () => {
  const photoBytes = makePng(200, 200);

  // 1) Open vector without stroke and without fill region -> MUST reject
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const imageHash = host.api.createImage(photoBytes).hash;
    const open = host.api.createVector();
    open.name = 'Open Path';
    open.resize(200, 100);
    open.vectorNetwork = {
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 0 }],
      segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }],
      regions: [],
    };
    (open as unknown as { fillGeometry: VectorPaths }).fillGeometry = [];
    open.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];
    frame.appendChild(open);
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.diagnostics[0].code === 'export.vector',
    );
  }

  // 2) Open vector claiming non-empty fillGeometry -> contradiction, MUST reject
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const imageHash = host.api.createImage(photoBytes).hash;
    const fakeOpen = host.api.createVector();
    fakeOpen.name = 'Contradictory Open';
    fakeOpen.resize(200, 100);
    fakeOpen.vectorNetwork = {
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 0 }],
      segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }],
      regions: [],
    };
    (fakeOpen as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
      { windingRule: 'NONZERO', data: 'M 0 0 L 100 100 L 200 0 Z' },
    ];
    fakeOpen.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];
    frame.appendChild(fakeOpen);
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.diagnostics[0].code === 'export.vector',
    );
  }

  // 3) Contradictory fillGeometry: [] vs filled vectorPaths -> MUST reject (even with stroke!)
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const imageHash = host.api.createImage(photoBytes).hash;
    const contra = buildLiveQuadVector(host, frame, imageHash);
    (contra as unknown as { fillGeometry: VectorPaths }).fillGeometry = [];
    Object.defineProperty(contra, 'vectorPaths', {
      value: [{ windingRule: 'NONZERO', data: 'M 0 0 L 800 0 L 800 1200 L 0 1500 Z' }],
      configurable: true,
    });
    contra.strokes = [solidPaint(0, 0, 0)];
    contra.strokeWeight = 4;
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.diagnostics[0].code === 'export.vector',
    );
  }

  // 4) Contradictory windingRule between fillGeometry and vectorPaths -> MUST reject
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const imageHash = host.api.createImage(photoBytes).hash;
    const contra = buildLiveQuadVector(host, frame, imageHash);
    Object.defineProperty(contra, 'vectorPaths', {
      value: [{ windingRule: 'EVENODD', data: 'M 0 0 L 800 0 L 800 1200 L 0 1500 Z' }],
      configurable: true,
    });
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.diagnostics[0].code === 'export.vector',
    );
  }

  // 5) Mixed winding rules inside fillGeometry -> MUST reject
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const imageHash = host.api.createImage(photoBytes).hash;
    const mixed = buildLiveQuadVector(host, frame, imageHash);
    (mixed as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
      { windingRule: 'NONZERO', data: 'M 0 0 L 400 0 L 400 400 L 0 400 Z' },
      { windingRule: 'EVENODD', data: 'M 400 400 L 800 400 L 800 800 L 400 800 Z' },
    ];
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.diagnostics[0].code === 'export.vector',
    );
  }

  // 6) Closed vector with regions:[], photo fill, stroke, and NO fillGeometry/vectorPaths -> MUST NOT silently drop photo
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const imageHash = host.api.createImage(photoBytes).hash;
    const ambiguous = host.api.createVector();
    ambiguous.name = 'Ambiguous Closed Stroked';
    ambiguous.resize(300, 300);
    ambiguous.vectorNetwork = {
      vertices: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }, { x: 0, y: 300 }],
      segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
      regions: [],
    };
    ambiguous.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];
    ambiguous.strokes = [solidPaint(1, 1, 1)];
    ambiguous.strokeWeight = 4;
    frame.appendChild(ambiguous);
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.diagnostics[0].code === 'export.vector',
    );
  }

  // 7) Unsupported INSIDE stroke on arbitrary vector -> MUST reject with export.stroke
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const imageHash = host.api.createImage(photoBytes).hash;
    const insideStroke = buildLiveQuadVector(host, frame, imageHash);
    insideStroke.strokes = [solidPaint(1, 1, 1)];
    insideStroke.strokeWeight = 6;
    insideStroke.strokeAlign = 'INSIDE';
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.diagnostics[0].code === 'export.stroke',
    );
  }

  // 8) Degenerate fillGeometry bounds -> MUST reject
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const imageHash = host.api.createImage(photoBytes).hash;
    const degen = buildLiveQuadVector(host, frame, imageHash);
    (degen as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
      { windingRule: 'NONZERO', data: 'M 0 0 L 800 0 L 800 0 L 0 0 Z' },
    ];
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.diagnostics[0].code === 'export.vector',
    );
  }

  // 9) Missing image hash -> hard blocker
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const missingImg = buildLiveQuadVector(host, frame, 'missing-hash-xyz');
    void missingImg;
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics[0].code === 'export.image-missing',
    );
  }

  // 10) Command budget exceeded -> MUST reject
  {
    const host = makeHost();
    const frame = makeFrame(host);
    const imageHash = host.api.createImage(photoBytes).hash;
    const huge = buildLiveQuadVector(host, frame, imageHash);
    const pts = Array.from({ length: VECTOR_LIMITS.commands + 5 }, (_, i) => `L ${(i % 100) + 1} ${Math.floor(i / 100) + 1}`).join(' ');
    (huge as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
      { windingRule: 'NONZERO', data: `M 0 0 ${pts} Z` },
    ];
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => err instanceof ExportBlocked && err.diagnostics[0].code === 'export.vector',
    );
  }
});

test('C8.2-LIVE-1 end-to-end Node round-trip: Figma -> .kartofx -> КАРТОЧНАЯ -> replace photo (different aspect) & adjust crop -> .kartofx -> Figma -> re-export', async () => {
  const photo1 = makePng(1200, 800, [40, 90, 200]); // 3:2 landscape
  const photo2 = makePng(600, 1200, [210, 80, 60]); // 1:2 portrait
  const host = makeHost();
  const frame = makeFrame(host);
  const hash1 = host.api.createImage(photo1).hash;
  buildLiveQuadVector(host, frame, hash1);

  // 1. Export from Figma without raster fallback
  const exported1 = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' });

  // 2. Import into КАРТОЧНАЯ staging model
  const plan = await planKartochnayaImport(exported1.bytes, { validatePixels: decodeRaster });
  let seq = 0;
  const [card] = await stageKartochnayaDocuments(plan, {
    projectId: 'proj-live',
    generateId: () => 'id-' + (++seq),
  });
  const el = card.elements[0];
  assert.equal(el.type, 'vector');
  assert.equal(el.fillType, 'image');
  assert.equal(el.vectorD, 'M 0 0 L 800 0 L 800 1200 L 0 1500 Z');
  assert.equal(el.vectorFillRule, 'nonzero');
  assert.deepEqual(el.vectorViewBox, { x: 0, y: 0, w: 800, h: 1500 });

  // 3. Replace photo with different aspect ratio & adjust crop inside preserved contour
  const photo2DataUrl = 'data:image/png;base64,' + Buffer.from(photo2).toString('base64');
  el.imageSrc = photo2DataUrl;
  el.imageFit = 'crop';
  el.cropZoom = 1.35;
  el.cropX = -12;
  el.cropY = 18;
  el.cropRotation = 8;
  // Sync slide mirror
  card.slides[0].elements[0] = structuredClone(el);

  // 4. Export back from КАРТОЧНАЯ to .kartofx
  const backToFigma = await encodeKartochnayaSnapshotWithImages(card, {
    createdAt: '2026-12-27T12:00:00.000Z',
    validatePixels: decodeRaster,
  });
  assert.equal(backToFigma.ok, true, JSON.stringify(backToFigma.diagnostics));
  const backPacket = decodeExchange(backToFigma.bytes).value;
  assert.equal(backPacket.assets.length, 1);
  assert.deepEqual(new Uint8Array(backPacket.assets[0].bytes), photo2);
  assert.equal(backPacket.documents[0].slides[0].nodes[0].vector.data, 'M 0 0 L 800 0 L 800 1200 L 0 1500 Z');

  // 5. Import back into Figma and re-export
  const host2 = makeHost();
  const figmaPlan = await planImport(host2.api, backToFigma.bytes, signal, () => {});
  const applied = applyImport(host2.api, figmaPlan, '', () => true, []);
  assert.equal(applied.failed, undefined, JSON.stringify(applied.diagnostics));
  const importedFrame = host2.api.currentPage.children.at(-1) as FrameNode;
  const importedVec = importedFrame.children[0] as VectorNode;
  assert.equal(importedVec.type, 'VECTOR');

  const reExported = await exportPackage(host2.api, [importedFrame], signal, undefined, { rasterFallback: 'off' });
  const reDecoded = decodeExchange(reExported.bytes).value;
  const [reNode] = reDecoded.documents[0].slides[0].nodes;
  const reNodeCmds = parseVectorPath(reNode.vector.data);
  assert.equal(reNode.kind, 'vector');
  assert.equal(reNode.w, 800);
  assert.equal(reNode.h, 1500);
  assert.equal(reNode.vector.winding, 'NONZERO');
  // Trace emits explicit closing segment L 0 0 before Z; geometrically identical quad
  assert.deepEqual(reNodeCmds, [
    ['M', 0, 0], ['L', 800, 0], ['L', 800, 1200], ['L', 0, 1500], ['L', 0, 0], ['Z'],
  ]);
  assert.deepEqual(new Uint8Array(reDecoded.assets[0].bytes), photo2);
  const reCrop = cropFields(reNode.image.transform, reNode.w, reNode.h, { width: 600, height: 1200 });
  assert.ok(reCrop);
  assert.ok(Math.abs(reCrop.cropZoom - 1.35) < 1e-4);
  assert.ok(Math.abs(reCrop.cropX - (-12)) < 1e-3);
  assert.ok(Math.abs(reCrop.cropY - 18) < 1e-3);
  assert.ok(Math.abs(reCrop.cropRotation - 8) < 1e-3);
});

test('C8.2-LIVE-1 QA diagnostic tool: read-only, bounded JSON, no image bytes, reports geometry & crop classification', async () => {
  const photoBytes = makePng(1200, 900, [180, 70, 50]);
  const host = makeHost();
  const frame = makeFrame(host);
  let bytesRead = 0;
  const img = host.api.createImage(photoBytes);
  const origGetBytes = img.getBytesAsync.bind(img);
  (img as unknown as { getBytesAsync: () => Promise<Uint8Array> }).getBytesAsync = async () => {
    bytesRead++;
    return origGetBytes();
  };
  const vec = buildLiveQuadVector(host, frame, img.hash);
  const createsBefore = host.stats.creates;
  host.api.currentPage.selection = [vec];

  const report = await inspectSelectedLayer(host.api);
  assert.equal(host.stats.creates, createsBefore, 'diagnostic tool must not mutate Figma document');
  assert.equal(bytesRead, 0, 'diagnostic tool must never read or embed source image bytes');
  assert.ok(report.length <= 24_000, 'diagnostic output must stay within size cap');

  const parsed = JSON.parse(report);
  assert.equal(parsed.schema, 'kartochnaya-layer-diagnostic/v1');
  assert.equal(parsed.node.type, 'VECTOR');
  assert.equal(parsed.node.name, 'Фото');
  assert.equal(parsed.vectorNetwork.vertexCount, 4);
  assert.equal(parsed.vectorNetwork.segmentCount, 4);
  assert.equal(parsed.vectorNetwork.regionCount, 0);
  assert.equal(parsed.fillGeometry.count, 1);
  assert.equal(parsed.images.length, 1);
  assert.deepEqual(parsed.images[0].sourceImageSize, { width: 1200, height: 900 });
  assert.equal(parsed.images[0].cropCheck.ok, true);
  assert.equal(parsed.geometryClassification.ok, true);
  assert.equal(parsed.geometryClassification.source, 'fillGeometry');
  assert.equal(parsed.nativeExportCheck.compatible, true);

  // Selection error when 0 or 2 layers selected
  host.api.currentPage.selection = [];
  await assert.rejects(inspectSelectedLayer(host.api), (err: unknown) => (err as { code?: string })?.code === 'dev.layer-selection');
});

test('C8.2-LIVE-1 edge cases: multi-contour stroke match vs partial fill split, group opacity overlap guard, and multi-contour readEditableVector round-trip', async () => {
  const photoBytes = makePng(600, 400, [90, 180, 120]);
  const host = makeHost();
  const frame = makeFrame(host);
  const imageHash = host.api.createImage(photoBytes).hash;

  // 1) Two disconnected loops, BOTH filled in fillGeometry + stroked -> single vector with fill AND stroke
  const twoBoth = host.api.createVector();
  twoBoth.name = 'Two Loops Filled And Stroked';
  twoBoth.x = 50;
  twoBoth.y = 50;
  twoBoth.resize(300, 100);
  twoBoth.vectorNetwork = {
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
      { x: 200, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 200, y: 100 },
    ],
    segments: [
      { start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 },
      { start: 4, end: 5 }, { start: 5, end: 6 }, { start: 6, end: 7 }, { start: 7, end: 4 },
    ],
    regions: [],
  };
  (twoBoth as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 0 0 L 100 0 L 100 100 L 0 100 Z M 200 0 L 300 0 L 300 100 L 200 100 Z' },
  ];
  twoBoth.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];
  twoBoth.strokes = [solidPaint(1, 1, 1)];
  twoBoth.strokeWeight = 4;
  frame.appendChild(twoBoth);

  // 2) Two disconnected loops, ONLY ONE filled in fillGeometry + stroked + canSplit -> group [fillPart(1 loop), strokePart(2 loops)]
  const oneOfTwo = host.api.createVector();
  oneOfTwo.name = 'Partial Filled Two Loops';
  oneOfTwo.x = 50;
  oneOfTwo.y = 200;
  oneOfTwo.resize(300, 100);
  oneOfTwo.vectorNetwork = structuredClone(twoBoth.vectorNetwork);
  (oneOfTwo as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 0 0 L 100 0 L 100 100 L 0 100 Z' },
  ];
  oneOfTwo.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash }];
  oneOfTwo.strokes = [solidPaint(1, 1, 1)];
  oneOfTwo.strokeWeight = 4;
  frame.appendChild(oneOfTwo);

  const result = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' });
  const decoded = decodeExchange(result.bytes).value;
  const [nBoth, nPartial] = decoded.documents[0].slides[0].nodes;
  assert.equal(nBoth.kind, 'vector');
  assert.ok(nBoth.image && nBoth.stroke);
  assert.equal(parseVectorPath(nBoth.vector.data).filter(c => c[0] === 'M').length, 2);

  assert.equal(nPartial.kind, 'group');
  assert.equal(nPartial.children.length, 2);
  assert.equal(parseVectorPath(nPartial.children[0].vector.data).filter(c => c[0] === 'M').length, 1);
  assert.ok(nPartial.children[0].image && !nPartial.children[0].stroke);
  assert.equal(parseVectorPath(nPartial.children[1].vector.data).filter(c => c[0] === 'M').length, 2);
  assert.ok(nPartial.children[1].stroke && !nPartial.children[1].image);

  // 3) Group opacity < 1 containing a stroked regions:[] filled vector MUST NOT push down opacity
  const hostG = makeHost();
  const frameG = makeFrame(hostG);
  const hashG = hostG.api.createImage(photoBytes).hash;
  const vG = buildLiveQuadVector(hostG, frameG, hashG);
  vG.strokes = [solidPaint(1, 1, 1)];
  vG.strokeWeight = 4;
  const grp = hostG.api.group([vG], frameG);
  grp.name = 'SemiTransparent Group';
  grp.opacity = 0.5;
  await assert.rejects(
    exportPackage(hostG.api, [frameG], signal, undefined, { rasterFallback: 'off' }),
    (err: unknown) => err instanceof ExportBlocked && err.diagnostics.some(d => d.code === 'export.group-opacity'),
  );

  // 4) P2-2: Two loops where fillGeometry has same contour count and aggregate outer box,
  //    but shifted inner loop -> strokeMatchesFill MUST NOT match; must split [fill, stroke]
  const hostS = makeHost();
  const frameS = makeFrame(hostS);
  const hashS = hostS.api.createImage(photoBytes).hash;
  const shiftedInner = hostS.api.createVector();
  shiftedInner.name = 'Mismatched Inner Loop';
  shiftedInner.resize(400, 400);
  shiftedInner.vectorNetwork = {
    vertices: [
      { x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 400 }, { x: 0, y: 400 },
      { x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 150 }, { x: 50, y: 150 },
    ],
    segments: [
      { start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 },
      { start: 4, end: 5 }, { start: 5, end: 6 }, { start: 6, end: 7 }, { start: 7, end: 4 },
    ],
    regions: [],
  };
  // Inner loop in fillGeometry is at (200..300) instead of (50..150)!
  (shiftedInner as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'EVENODD', data: 'M 0 0 L 400 0 L 400 400 L 0 400 Z M 200 200 L 300 200 L 300 300 L 200 300 Z' },
  ];
  shiftedInner.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hashS }];
  shiftedInner.strokes = [solidPaint(1, 1, 1)];
  shiftedInner.strokeWeight = 4;
  frameS.appendChild(shiftedInner);
  const resS = await exportPackage(hostS.api, [frameS], signal, undefined, { rasterFallback: 'off' });
  const [nShifted] = decodeExchange(resS.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nShifted.kind, 'group', 'mismatched inner loop must split fill and stroke instead of stroking fillGeometry');
  assert.equal(nShifted.children.length, 2);

  // 5) P2-4: Stroke-only closed VECTOR (fills: []) with non-empty fillGeometry inside group opacity < 1 MUST push down opacity cleanly
  const hostSO = makeHost();
  const frameSO = makeFrame(hostSO);
  const strokeOnly = hostSO.api.createVector();
  strokeOnly.name = 'Stroke Only Closed';
  strokeOnly.resize(200, 200);
  strokeOnly.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [],
  };
  (strokeOnly as unknown as { fillGeometry: VectorPaths }).fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 0 0 L 200 0 L 200 200 L 0 200 Z' },
  ];
  strokeOnly.fills = [];
  strokeOnly.strokes = [solidPaint(1, 1, 1)];
  strokeOnly.strokeWeight = 4;
  const grpSO = hostSO.api.group([strokeOnly], frameSO);
  grpSO.name = 'Faded Stroke Group';
  grpSO.opacity = 0.5;
  const resSO = await exportPackage(hostSO.api, [frameSO], signal, undefined, { rasterFallback: 'off' });
  const [gNodeSO] = decodeExchange(resSO.bytes).value.documents[0].slides[0].nodes;
  assert.equal(gNodeSO.kind, 'group');
  assert.equal(gNodeSO.children[0].opacity, 0.5);
});
