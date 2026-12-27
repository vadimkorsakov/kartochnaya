import { PNG } from 'pngjs';
import { EXCHANGE_LIMITS } from '../../src/exchange/index.mjs';
import { inspectStaticGif } from '../../src/exchange/gif.mjs';
import { exportPackage, ExportBlocked } from '../../integrations/figma/src/export.ts';
import { mockHost } from '../../integrations/figma/test/host.mjs';

function makeStaticGif(width, height, comment = '') {
  const out = [];
  out.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61);
  out.push(width & 0xff, (width >> 8) & 0xff, height & 0xff, (height >> 8) & 0xff, 0x80, 0x00, 0x00);
  out.push(0x10, 0x20, 0x30, 0xff, 0xff, 0xff);
  if (comment.length > 0) {
    const cBytes = new TextEncoder().encode(comment);
    out.push(0x21, 0xfe, cBytes.length, ...cBytes, 0x00);
  }
  out.push(0x2c, 0, 0, 0, 0, width & 0xff, (width >> 8) & 0xff, height & 0xff, (height >> 8) & 0xff, 0x00);
  const minimum = 2, clear = 4, stop = 5;
  out.push(minimum);
  const packed = [];
  let bitBuf = 0, bitCount = 0;
  const emit = (code, w) => {
    bitBuf |= code << bitCount;
    bitCount += w;
    while (bitCount >= 8) { packed.push(bitBuf & 0xff); bitBuf >>>= 8; bitCount -= 8; }
  };
  let codeWidth = 3, next = 6, previous = 0, remaining = width * height;
  emit(clear, codeWidth);
  emit(0, codeWidth);
  previous = 1;
  remaining -= 1;
  while (remaining > 0) {
    if (next < 4096 && remaining >= previous + 1) {
      emit(next, codeWidth);
      const len = previous + 1;
      remaining -= len;
      next++;
      if (next === (1 << codeWidth) && codeWidth < 12) codeWidth++;
      previous = len;
    } else {
      const maxLen = next === 6 ? 1 : next - 5;
      const take = Math.min(remaining, maxLen);
      emit(take === 1 ? 0 : take + 4, codeWidth);
      remaining -= take;
      if (next < 4096) { next++; if (next === (1 << codeWidth) && codeWidth < 12) codeWidth++; }
      previous = take;
    }
  }
  emit(stop, codeWidth);
  if (bitCount > 0) packed.push(bitBuf & 0xff);
  for (let i = 0; i < packed.length; i += 255) {
    const end = Math.min(packed.length, i + 255);
    out.push(end - i);
    for (let j = i; j < end; j++) out.push(packed[j]);
  }
  out.push(0x00, 0x3b);
  return new Uint8Array(out);
}

function makeQuadrantPng(width, height) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const right = x >= width / 2;
      const bottom = y >= height / 2;
      // TL red, TR green, BL blue, BR yellow
      const [r, g, b] = !right && !bottom ? [255, 0, 0]
        : right && !bottom ? [0, 255, 0]
          : !right && bottom ? [0, 0, 255]
            : [255, 255, 0];
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }
  return new Uint8Array(PNG.sync.write(png));
}

function makeSolidPng(width, height, [r, g, b]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  return new Uint8Array(PNG.sync.write(png));
}

if (process.argv.includes('--live-vector-image')) {
  const photoPng = makeSolidPng(1200, 800, [30, 100, 230]);
  const liveHost = mockHost({
    imageBytes: photoPng,
    imageDimensions: bytes => {
      const p = PNG.sync.read(Buffer.from(bytes));
      return { width: p.width, height: p.height };
    },
    fontNames: [{ family: 'Roboto', style: 'Regular' }],
  });
  const liveFrame = liveHost.api.createFrame();
  liveFrame.name = 'Кв. Белый 12 Туман';
  liveFrame.resize(2000, 2000);
  liveFrame.fills = [{ type: 'SOLID', color: { r: 0.08, g: 0.08, b: 0.1 }, opacity: 1 }];
  const photoHash = liveHost.api.createImage(photoPng).hash;

  const vec = liveHost.api.createVector();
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
  vec.fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 0 0 L 800 0 L 800 1200 L 0 1500 Z' },
  ];
  vec.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: photoHash, visible: true, opacity: 1 }];
  vec.strokes = [];
  let exportAsyncCalls = 0;
  vec.exportAsync = async () => {
    exportAsyncCalls++;
    return photoPng;
  };
  liveFrame.appendChild(vec);

  // Second vector: reflected (det = -1 -> flipY: true in editor) with regions: [] + fillGeometry
  const refVec = liveHost.api.createVector();
  refVec.name = 'Отражённый контур';
  refVec.resize(500, 500);
  refVec.relativeTransform = [[1, 0, 1200], [0, -1, 800]];
  refVec.vectorNetwork = {
    vertices: [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 400 }, { x: 0, y: 500 }],
    segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
    regions: [],
  };
  refVec.fillGeometry = [
    { windingRule: 'NONZERO', data: 'M 0 0 L 500 0 L 500 400 L 0 500 Z' },
  ];
  refVec.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: photoHash, visible: true, opacity: 1 }];
  refVec.strokes = [];
  refVec.exportAsync = async () => {
    exportAsyncCalls++;
    return photoPng;
  };
  liveFrame.appendChild(refVec);

  const res = await exportPackage(liveHost.api, [liveFrame], { aborted: false }, undefined, {
    rasterFallback: 'off',
  });
  if (exportAsyncCalls !== 0) {
    throw new Error('exportAsync must not be called for native vector+image');
  }
  process.stdout.write(Buffer.from(res.bytes));
  process.exit(0);
}

if (process.argv.includes('--nested-r3')) {
  const blueNormPng = makeSolidPng(200, 150, [30, 90, 240]);
  const orangeFallbackPng = makeSolidPng(160, 120, [245, 110, 30]);

  const r3Host = mockHost({
    imageBytes: orangeFallbackPng,
    imageDimensions: bytes => {
      if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
        return inspectStaticGif(bytes, EXCHANGE_LIMITS, '/dim');
      }
      const p = PNG.sync.read(Buffer.from(bytes));
      return { width: p.width, height: p.height };
    },
    fontNames: [{ family: 'Roboto', style: 'Regular' }],
  });

  const outer = r3Host.api.createFrame();
  outer.name = 'Outer R3 E2E';
  outer.resize(1000, 800);
  outer.fills = [{ type: 'SOLID', color: { r: 0.08, g: 0.08, b: 0.12 }, opacity: 1 }];

  const inner = r3Host.api.createFrame();
  inner.name = 'Inner R3 E2E';
  inner.resize(600, 500);
  inner.x = 200;
  inner.y = 150;
  inner.fills = [{ type: 'SOLID', color: { r: 0.14, g: 0.14, b: 0.2 }, opacity: 1 }];
  outer.appendChild(inner);

  // 4 distinct static GIFs with differing metadata normalizing to 1 identical blue PNG
  const gifPositions = [[40, 40], [260, 40], [40, 220], [260, 220]];
  for (let i = 0; i < 4; i++) {
    const gifBytes = makeStaticGif(200, 150, `r3-e2e-gif-${i}`);
    const hash = r3Host.api.createImage(gifBytes).hash;
    const rect = r3Host.api.createRectangle();
    rect.name = `NormGif_${i}`;
    rect.resize(200, 150);
    rect.x = gifPositions[i][0];
    rect.y = gifPositions[i][1];
    rect.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
    inner.appendChild(rect);
  }

  // 1 angular gradient fallback layer inside innerFrame (orange PNG)
  const angular = r3Host.api.createRectangle();
  angular.name = 'AngularR3Fallback';
  angular.resize(160, 120);
  angular.x = 220;
  angular.y = 360;
  angular.fills = [{
    type: 'GRADIENT_ANGULAR', opacity: 1,
    gradientTransform: [[1, 0, 0], [0, 1, 0]],
    gradientStops: [
      { position: 0, color: { r: 1, g: 0.2, b: 0, a: 1 } },
      { position: 1, color: { r: 0, g: 0.2, b: 1, a: 1 } },
    ],
  }];
  angular.exportAsync = async () => orangeFallbackPng;
  inner.appendChild(angular);

  const normalizeRaster = async () => blueNormPng;
  let token;
  try {
    await exportPackage(r3Host.api, [outer, inner], { aborted: false }, undefined, { series: false, normalizeRaster });
    throw new Error('expected ExportBlocked offer for AngularR3Fallback');
  } catch (err) {
    if (!(err instanceof ExportBlocked) || err.hasHardBlockers || !err.consentToken) throw err;
    token = err.consentToken;
  }

  const res = await exportPackage(r3Host.api, [outer, inner], { aborted: false }, undefined, {
    series: false,
    normalizeRaster,
    rasterFallback: { approvedFingerprint: token },
  });
  process.stdout.write(Buffer.from(res.bytes));
  process.exit(0);
}

const quadPng = makeQuadrantPng(1000, 500);
const fallbackPng = makeSolidPng(240, 240, [240, 100, 40]);

const host = mockHost({
  imageBytes: quadPng,
  imageDimensions: bytes => {
    const p = PNG.sync.read(Buffer.from(bytes));
    return { width: p.width, height: p.height };
  },
  fontNames: [
    { family: 'Roboto', style: 'Regular' },
    { family: 'Roboto', style: 'Bold' },
  ],
});

const frame = host.api.createFrame();
frame.name = 'C8.2-R1 E2E';
frame.resize(2000, 2000);
frame.fills = [{ type: 'SOLID', color: { r: 0.06, g: 0.06, b: 0.1 }, opacity: 1 }];
const quadHash = host.api.createImage(quadPng).hash;

// 1) Rotated 90 FILL asymmetric 1000x500 photo inside 500x1000 rect at (50, 50)
// Tests P1-3 exact scale 1.0 (not 2.0) and all 4 quadrant positions
const rotPhoto = host.api.createRectangle();
rotPhoto.name = 'RotatedQuad';
rotPhoto.resize(500, 1000);
rotPhoto.x = 50;
rotPhoto.y = 50;
rotPhoto.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: quadHash, rotation: 90 }];
frame.appendChild(rotPhoto);

// 2) Off-center VECTOR with horizontal LINEAR gradient (red -> blue across node [0..200], geometry in [100..200])
const offVec = host.api.createVector();
offVec.name = 'OffCenterGrad';
offVec.resize(200, 200);
offVec.x = 650;
offVec.y = 100;
offVec.fills = [{
  type: 'GRADIENT_LINEAR', opacity: 1,
  gradientTransform: [[1, 0, 0], [0, 1, 0]],
  gradientStops: [
    { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
    { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
  ],
}];
offVec.vectorNetwork = {
  vertices: [{ x: 100, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 100, y: 200 }],
  segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 }],
  regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] }],
};
frame.appendChild(offVec);

// 3) Sharp RECTANGLE with OUTSIDE stroke (corner MUST stay 0) + pill RECTANGLE (cornerRadius 999 clamped)
const sharp = host.api.createRectangle();
sharp.name = 'SharpOutside';
sharp.resize(200, 200);
sharp.x = 1000;
sharp.y = 100;
sharp.cornerRadius = 0;
sharp.fills = [{ type: 'SOLID', color: { r: 0, g: 0.3, b: 0.9 }, opacity: 1 }];
sharp.strokes = [{ type: 'SOLID', color: { r: 1, g: 0.9, b: 0 }, opacity: 1 }];
sharp.strokeAlign = 'OUTSIDE';
sharp.strokeWeight = 20;
frame.appendChild(sharp);

const pill = host.api.createRectangle();
pill.name = 'Pill999';
pill.resize(300, 120);
pill.x = 1300;
pill.y = 100;
pill.cornerRadius = 999;
pill.fills = [{ type: 'SOLID', color: { r: 0.1, g: 0.85, b: 0.45 }, opacity: 1 }];
frame.appendChild(pill);

// 4) Native opaque ALPHA mask pair
const maskRect = host.api.createRectangle();
maskRect.name = 'AlphaMask';
maskRect.resize(200, 200);
maskRect.x = 650;
maskRect.y = 450;
maskRect.isMask = true;
maskRect.maskType = 'ALPHA';
maskRect.fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1 }];
const maskPhoto = host.api.createRectangle();
maskPhoto.name = 'MaskedQuad';
maskPhoto.resize(300, 300);
maskPhoto.x = 600;
maskPhoto.y = 400;
maskPhoto.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: quadHash }];
const maskGroup = host.api.group([maskRect, maskPhoto], frame);
maskGroup.name = 'NativeAlphaMask';

// 5) Explicit local raster fallback layer (angular gradient) via 2-step consentToken flow
const angular = host.api.createRectangle();
angular.name = 'AngularFallback';
angular.resize(240, 240);
angular.x = 1000;
angular.y = 450;
angular.fills = [{
  type: 'GRADIENT_ANGULAR', opacity: 1,
  gradientTransform: [[1, 0, 0], [0, 1, 0]],
  gradientStops: [
    { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
    { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
  ],
}];
angular.exportAsync = async () => fallbackPng;
frame.appendChild(angular);

// 6) Editable text layer
const headline = host.api.createText();
headline.name = 'Headline';
headline.fontName = { family: 'Roboto', style: 'Regular' };
headline.fontSize = 84;
headline.characters = 'CONCERT 2026';
headline.textAutoResize = 'NONE';
headline.resize(1200, 160);
headline.x = 100;
headline.y = 1300;
headline.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 }, opacity: 1 }];
frame.appendChild(headline);

let consentToken;
try {
  await exportPackage(host.api, [frame], { aborted: false });
  throw new Error('expected ExportBlocked offer for AngularFallback');
} catch (err) {
  if (!(err instanceof ExportBlocked) || err.hasHardBlockers || !err.consentToken) throw err;
  consentToken = err.consentToken;
}

const result = await exportPackage(host.api, [frame], { aborted: false }, undefined, {
  rasterFallback: { approvedFingerprint: consentToken },
});
process.stdout.write(Buffer.from(result.bytes));
