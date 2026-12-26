import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { decodeExchange, EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
import { inspectStaticGif } from '../../../src/exchange/gif.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { inspectWebP } from '../../../src/exchange/webp.mjs';
import { exportPackage, ExportBlocked } from '../src/export.ts';
import { gradientInBox } from '../src/gradient.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };
const photoPath = (name: string) => new URL('./photos/' + name, import.meta.url);

const solidPaint = (r: number, g: number, b: number, opacity = 1): SolidPaint => ({
  type: 'SOLID', color: { r, g, b }, opacity,
});

const angularPaint = (): GradientPaint => ({
  type: 'GRADIENT_ANGULAR',
  opacity: 1,
  gradientTransform: [[1, 0, 0], [0, 1, 0]],
  gradientStops: [
    { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
    { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
  ],
});

function makePng(width: number, height: number, seed = 1) {
  const png = new PNG({ width, height });
  png.data[0] = seed & 255;
  png.data[1] = (seed >> 8) & 255;
  png.data[2] = (seed >> 16) & 255;
  png.data[3] = 255;
  return new Uint8Array(PNG.sync.write(png, { deflateLevel: 1 }));
}

function inspectDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return inspectStaticGif(bytes, EXCHANGE_LIMITS, '/dim');
  }
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    const info = inspectWebP(bytes, EXCHANGE_LIMITS, '/dim');
    return (info.orientation ?? 1) >= 5 ? { width: info.height, height: info.width } : { width: info.width, height: info.height };
  }
  const info = inspectImage(bytes, EXCHANGE_LIMITS, '/dim');
  if (!info) throw new Error('Unable to inspect mock image dimensions');
  return (info.orientation ?? 1) >= 5 ? { width: info.height, height: info.width } : { width: info.width, height: info.height };
}

/**
 * Generates a minimal valid static GIF89a (solid palette index 0) with optional
 * comment extension metadata. Verified against inspectStaticGif.
 */
function makeStaticGif(width: number, height: number, comment = ''): Uint8Array {
  const out: number[] = [];
  // GIF89a header
  out.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61);
  // Logical Screen Descriptor: width, height, GCT flag (2 colors), bg=0, aspect=0
  out.push(width & 0xff, (width >> 8) & 0xff, height & 0xff, (height >> 8) & 0xff, 0x80, 0x00, 0x00);
  // Global Color Table: 2 RGB entries
  out.push(0x10, 0x20, 0x30, 0xff, 0xff, 0xff);
  // Optional Comment Extension (0x21 0xFE) to vary bytes without changing pixels
  if (comment.length > 0) {
    const cBytes = new TextEncoder().encode(comment);
    out.push(0x21, 0xfe);
    for (let i = 0; i < cBytes.length; i += 255) {
      const slice = cBytes.subarray(i, Math.min(cBytes.length, i + 255));
      out.push(slice.length, ...slice);
    }
    out.push(0x00);
  }
  // Image Descriptor: left=0, top=0, w, h, flags=0
  out.push(0x2c, 0, 0, 0, 0, width & 0xff, (width >> 8) & 0xff, height & 0xff, (height >> 8) & 0xff, 0x00);
  // LZW Minimum Code Size = 2 (clear=4, stop=5)
  const minimum = 2;
  const clear = 1 << minimum;
  const stop = clear + 1;
  out.push(minimum);

  // Encode solid run of `width * height` zeros using LZW (matching verifyLzw)
  const packed: number[] = [];
  let bitBuf = 0;
  let bitCount = 0;
  const emit = (code: number, codeWidth: number) => {
    bitBuf |= code << bitCount;
    bitCount += codeWidth;
    while (bitCount >= 8) {
      packed.push(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  let codeWidth = minimum + 1;
  let next = stop + 1; // 6
  let previous = 0;
  let remaining = width * height;

  emit(clear, codeWidth);
  // First pixel: code 0 (length 1)
  emit(0, codeWidth);
  previous = 1;
  remaining -= 1;

  while (remaining > 0) {
    if (next < 4096 && remaining >= previous + 1) {
      // Emit KwKwK code `next` representing `previous + 1` zeros
      emit(next, codeWidth);
      const len = previous + 1;
      remaining -= len;
      next++;
      if (next === (1 << codeWidth) && codeWidth < 12) codeWidth++;
      previous = len;
    } else {
      // Largest existing entry has length maxLen = next === 6 ? 1 : next - 5
      const maxLen = next === 6 ? 1 : next - 5;
      const take = Math.min(remaining, maxLen);
      const code = take === 1 ? 0 : take + 4;
      emit(code, codeWidth);
      remaining -= take;
      if (next < 4096) {
        next++;
        if (next === (1 << codeWidth) && codeWidth < 12) codeWidth++;
      }
      previous = take;
    }
  }
  emit(stop, codeWidth);
  if (bitCount > 0) packed.push(bitBuf & 0xff);

  // Write LZW sub-blocks (max 255 bytes each) + block terminator + trailer
  for (let i = 0; i < packed.length; i += 255) {
    const end = Math.min(packed.length, i + 255);
    out.push(end - i);
    for (let j = i; j < end; j++) out.push(packed[j]);
  }
  out.push(0x00, 0x3b);
  const bytes = new Uint8Array(out);
  inspectStaticGif(bytes, EXCHANGE_LIMITS, '/test-gif');
  return bytes;
}

function makeHost(fallbackPng?: Uint8Array) {
  const defaultPng = fallbackPng ?? makePng(200, 120);
  return mockHost({
    imageBytes: defaultPng,
    imageDimensions: inspectDimensions,
    fontNames: [
      { family: 'Inter', style: 'Regular' },
      { family: 'Inter', style: 'Bold' },
      { family: 'Arial', style: 'Regular' },
    ],
  });
}

function makeFrame(host: ReturnType<typeof makeHost>, name: string, w = 2000, h = 2000) {
  const frame = host.api.createFrame();
  frame.name = name;
  frame.resize(w, h);
  frame.fills = [solidPaint(0.08, 0.08, 0.12)];
  return frame;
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

function makePolygonVector(host: ReturnType<typeof makeHost>, parent: FrameNode | GroupNode, name: string, sides: number, cx = 100, cy = 100, r = 80) {
  const vertices: VectorVertex[] = [];
  const segments: VectorSegment[] = [];
  const loop: number[] = [];
  for (let i = 0; i < sides; i++) {
    const angle = (2 * Math.PI * i) / sides;
    vertices.push({ x: Math.round((cx + r * Math.cos(angle)) * 100) / 100, y: Math.round((cy + r * Math.sin(angle)) * 100) / 100 });
    segments.push({ start: i, end: (i + 1) % sides });
    loop.push(i);
  }
  const vec = host.api.createVector();
  vec.name = name;
  vec.resize(200, 200);
  vec.vectorNetwork = {
    vertices,
    segments,
    regions: [{ windingRule: 'NONZERO', loops: [loop] }],
  };
  vec.fills = [solidPaint(0.2, 0.6, 0.8)];
  vec.strokes = [];
  parent.appendChild(vec);
  return vec;
}

// ---------------------------------------------------------------------------
// 1. R2 Review P1 — Nested frames layer loss (series: false AND series: true)
// ---------------------------------------------------------------------------

for (const series of [false, true] as const) {
  test(`R3 P1: nested [outerFrame, innerFrame] fallback populates image in BOTH outputs (series=${series})`, async () => {
    const fallbackPng = makePng(120, 120, 7);
    const host = makeHost(fallbackPng);
    const outerFrame = makeFrame(host, 'OuterFrame', 800, 800);
    const innerFrame = host.api.createFrame();
    innerFrame.name = 'InnerFrame';
    innerFrame.resize(400, 400);
    innerFrame.x = 100;
    innerFrame.y = 100;
    innerFrame.fills = [solidPaint(0.2, 0.2, 0.3)];
    outerFrame.appendChild(innerFrame);

    const angularRect = makeRect(host, innerFrame, 'AngularRect', 120, 120, 40, 40);
    angularRect.fills = [angularPaint()];
    angularRect.exportAsync = async () => fallbackPng;

    let consentToken: string | undefined;
    await assert.rejects(
      exportPackage(host.api, [outerFrame, innerFrame], signal, undefined, { series }),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked);
        assert.equal(err.hasHardBlockers, false);
        assert.ok(err.consentToken, 'offer must provide consentToken');
        consentToken = err.consentToken;
        return true;
      },
    );

    const res = await exportPackage(host.api, [outerFrame, innerFrame], signal, undefined, {
      series,
      rasterFallback: { approvedFingerprint: consentToken! },
    });
    const decoded = decodeExchange(res.bytes).value;
    const slides = series ? decoded.documents[0].slides : decoded.documents.map(d => d.slides[0]);
    assert.equal(slides.length, 2, 'must export both outerFrame and innerFrame');

    // Slide 0: outerFrame -> innerFrame (group) -> [fill, angularRect]
    const innerGroup = slides[0].nodes.find(n => n.name === 'InnerFrame');
    assert.ok(innerGroup && innerGroup.kind === 'group', 'outerFrame must contain InnerFrame group');
    const outerFallback = innerGroup.children.find(n => n.name === 'AngularRect');
    assert.ok(outerFallback && outerFallback.kind === 'rect', 'outerFrame must contain AngularRect');
    assert.ok(outerFallback.image, 'outerFrame AngularRect must have raster fallback image (not unresolved placeholder)');

    // Slide 1: innerFrame -> [angularRect]
    const innerFallback = slides[1].nodes.find(n => n.name === 'AngularRect');
    assert.ok(innerFallback && innerFallback.kind === 'rect', 'innerFrame must contain AngularRect');
    assert.ok(innerFallback.image, 'innerFrame AngularRect must have raster fallback image (not unresolved placeholder)');

    assert.equal(
      res.diagnostics.filter(d => d.code === 'export.raster-fallback').length,
      2,
      'export.raster-fallback warning count must match both replaced fallback slots',
    );
  });

  test(`R3 P1: outerFrame -> fadedGroup -> innerFrame -> angularRect has no unresolved placeholder (series=${series})`, async () => {
    const groupPng = makePng(400, 400, 11);
    const rectPng = makePng(120, 120, 12);
    const host = makeHost(groupPng);
    const outerFrame = makeFrame(host, 'OuterFrame', 800, 800);

    const overlapRect = makeRect(host, outerFrame, 'OverlapSibling', 200, 200, 50, 50);
    overlapRect.fills = [solidPaint(0.9, 0.3, 0.2)];

    const innerFrame = host.api.createFrame();
    innerFrame.name = 'InnerFrame';
    innerFrame.resize(300, 300);
    innerFrame.x = 100;
    innerFrame.y = 100;
    innerFrame.opacity = 1;
    innerFrame.fills = [solidPaint(0.15, 0.15, 0.25)];
    outerFrame.appendChild(innerFrame);

    const angularRect = makeRect(host, innerFrame, 'InnerAngular', 120, 120, 30, 30);
    angularRect.fills = [angularPaint()];
    angularRect.exportAsync = async () => rectPng;

    const fadedGroup = host.api.group([overlapRect, innerFrame], outerFrame);
    fadedGroup.name = 'FadedGroup';
    fadedGroup.opacity = 0.5;
    fadedGroup.exportAsync = async () => groupPng;

    let consentToken: string | undefined;
    await assert.rejects(
      exportPackage(host.api, [outerFrame, innerFrame], signal, undefined, { series }),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked);
        assert.equal(err.hasHardBlockers, false);
        assert.ok(err.consentToken);
        consentToken = err.consentToken;
        return true;
      },
    );

    const res = await exportPackage(host.api, [outerFrame, innerFrame], signal, undefined, {
      series,
      rasterFallback: { approvedFingerprint: consentToken! },
    });
    const decoded = decodeExchange(res.bytes).value;
    const slides = series ? decoded.documents[0].slides : decoded.documents.map(d => d.slides[0]);
    assert.equal(slides.length, 2);

    // Card/slide 0 replaces fadedGroup with raster
    const card0Node = slides[0].nodes.find(n => n.name === 'FadedGroup');
    assert.ok(card0Node && card0Node.kind === 'rect' && card0Node.image, 'card 0 must replace fadedGroup with raster image');

    // Card/slide 1 replaces angularRect with raster (no unresolved placeholder!)
    const card1Node = slides[1].nodes.find(n => n.name === 'InnerAngular');
    assert.ok(card1Node && card1Node.kind === 'rect' && card1Node.image, 'card 1 must replace angularRect with raster image');

    assert.equal(res.diagnostics.filter(d => d.code === 'export.raster-fallback').length, 2);
  });
}

// ---------------------------------------------------------------------------
// 2. R2 Review P2 — False export.asset-budget after image normalization
// ---------------------------------------------------------------------------

test('R3 P2: 4 static 4096x2048 GIFs normalizing to identical PNG + angular fallback succeeds with 2 unique assets', async () => {
  const normPng = makePng(4096, 2048, 99);
  const fallbackPng = makePng(200, 200, 42);
  const host = makeHost(fallbackPng);
  const frame = makeFrame(host, 'FourBigGifs', 2000, 2000);

  for (let i = 0; i < 4; i++) {
    const gifBytes = makeStaticGif(4096, 2048, `gif-meta-${i}`);
    const hash = host.api.createImage(gifBytes).hash;
    const r = makeRect(host, frame, `Gif_${i}`, 400, 200, i * 410, 0);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  }
  const ang = makeRect(host, frame, 'AngularFallback', 200, 200, 0, 300);
  ang.fills = [angularPaint()];
  ang.exportAsync = async () => fallbackPng;

  const normalizeRaster = async () => normPng;

  // Offer phase must NOT fail with false export.asset-budget
  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { normalizeRaster, rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(err.hasHardBlockers, false, `expected soft fallback offer, got ${err.diagnostics.map(d => d.code)}`);
      assert.equal(err.fallbackCandidates.length, 1);
      return true;
    },
  );

  // Confirm phase must succeed with exactly 2 unique assets (1 normalized PNG + 1 fallback PNG)
  const res = await exportPackage(host.api, [frame], signal, undefined, { normalizeRaster, rasterFallback: 'apply' });
  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.assets.length, 2, 'must deduplicate to 1 normalized PNG + 1 fallback PNG');
});

test('R3 P2: 6 static 4096x2048 GIFs normalizing to identical PNG + angular fallback succeeds with 2 unique assets', async () => {
  const normPng = makePng(4096, 2048, 101);
  const fallbackPng = makePng(200, 200, 43);
  const host = makeHost(fallbackPng);
  const frame = makeFrame(host, 'SixBigGifs', 2000, 2000);

  for (let i = 0; i < 6; i++) {
    const gifBytes = makeStaticGif(4096, 2048, `six-gif-meta-${i}`);
    const hash = host.api.createImage(gifBytes).hash;
    const r = makeRect(host, frame, `BigGif_${i}`, 250, 125, i * 260, 0);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  }
  const ang = makeRect(host, frame, 'AngularFallback', 200, 200, 0, 300);
  ang.fills = [angularPaint()];
  ang.exportAsync = async () => fallbackPng;

  const res = await exportPackage(host.api, [frame], signal, undefined, {
    normalizeRaster: async () => normPng,
    rasterFallback: 'apply',
  });
  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.assets.length, 2, '6 normalized 4096x2048 GIFs + 1 fallback must produce 2 unique assets');
});

test('R3 P2: 130 distinct tiny 16x16 GIF imageHashes normalizing to 1 PNG + fallback succeeds with 2 unique assets', async () => {
  const normPng = makePng(16, 16, 55);
  const fallbackPng = makePng(200, 200, 44);
  const host = makeHost(fallbackPng);
  const frame = makeFrame(host, 'ManyTinyGifs', 2000, 2000);

  for (let i = 0; i < 130; i++) {
    const gifBytes = makeStaticGif(16, 16, `tiny-gif-${i}`);
    const hash = host.api.createImage(gifBytes).hash;
    const r = makeRect(host, frame, `TinyGif_${i}`, 16, 16, (i % 20) * 20, Math.floor(i / 20) * 20);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  }
  const ang = makeRect(host, frame, 'AngularFallback', 200, 200, 0, 500);
  ang.fills = [angularPaint()];
  ang.exportAsync = async () => fallbackPng;

  const res = await exportPackage(host.api, [frame], signal, undefined, {
    normalizeRaster: async () => normPng,
    rasterFallback: 'apply',
  });
  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.assets.length, 2, '130 normalized GIFs + 1 fallback must deduplicate to 2 unique assets');
});

test('R3 P2: mixed GIF + WebP + EXIF-orientation-6 JPEG normalizing to identical 512x342 PNG deduplicates cleanly at 128-asset edge', async () => {
  const webpBytes = new Uint8Array(await readFile(photoPath('opaque.webp')));
  const jpegExif6Bytes = new Uint8Array(await readFile(photoPath('orientation-6.jpg')));
  const gifBytes = makeStaticGif(512, 342, 'mixed-format-gif');
  const norm512x342 = makePng(512, 342, 77);
  const fallbackPng = makePng(40, 40, 200);

  const host = makeHost(fallbackPng);
  const frame = makeFrame(host, 'MixedNormalized', 2000, 2000);

  // 126 distinct native small PNGs
  for (let i = 0; i < 126; i++) {
    const png = makePng(10, 10, i + 1);
    const hash = host.api.createImage(png).hash;
    const r = makeRect(host, frame, `Native_${i}`, 10, 10, (i % 20) * 12, Math.floor(i / 20) * 12);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  }

  // 3 mixed-format images (GIF + WebP + EXIF-6 JPEG) all normalizing to identical 512x342 PNG
  // Total distinct Figma hashes = 126 + 3 = 129 > 128, but final normalized assets = 126 + 1 + 1 = 128!
  const gifHash = host.api.createImage(gifBytes).hash;
  const webpHash = host.api.createImage(webpBytes).hash;
  const jpegHash = host.api.createImage(jpegExif6Bytes).hash;

  const rGif = makeRect(host, frame, 'MixedGif', 200, 134, 0, 300);
  rGif.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: gifHash }];
  const rWebp = makeRect(host, frame, 'MixedWebp', 200, 134, 210, 300);
  rWebp.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: webpHash }];
  const rJpeg = makeRect(host, frame, 'MixedExif6Jpeg', 200, 134, 420, 300);
  rJpeg.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: jpegHash }];

  const ang = makeRect(host, frame, 'MixedFallback', 40, 40, 0, 500);
  ang.fills = [angularPaint()];
  ang.exportAsync = async () => fallbackPng;

  const res = await exportPackage(host.api, [frame], signal, undefined, {
    normalizeRaster: async () => norm512x342,
    rasterFallback: 'apply',
  });
  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.assets.length, 128, '126 PNGs + 1 deduplicated mixed-format PNG + 1 fallback = 128 assets');
  const nodes = decoded.documents[0].slides[0].nodes;
  const nGif = nodes.find(n => n.name === 'MixedGif');
  const nWebp = nodes.find(n => n.name === 'MixedWebp');
  const nJpeg = nodes.find(n => n.name === 'MixedExif6Jpeg');
  assert.ok(nGif?.kind === 'rect' && nGif.image);
  assert.ok(nWebp?.kind === 'rect' && nWebp.image);
  assert.ok(nJpeg?.kind === 'rect' && nJpeg.image);
  assert.equal(nGif.image.id, nWebp.image.id, 'GIF and WebP must share normalized asset id');
  assert.equal(nGif.image.id, nJpeg.image.id, 'GIF and EXIF-6 JPEG must share normalized asset id');
});

// ---------------------------------------------------------------------------
// 3. Additional Audit Findings
// ---------------------------------------------------------------------------

test('R3 Audit: per-frame node budget on nested [outerFrame, innerFrame] throws ExportBlocked(export.node-budget), not ExchangeError', async () => {
  const host = makeHost();
  const outerFrame = makeFrame(host, 'OuterBudget', 2000, 2000);
  const innerFrame = host.api.createFrame();
  innerFrame.name = 'InnerBudget';
  innerFrame.resize(1000, 1000);
  innerFrame.fills = [];
  outerFrame.appendChild(innerFrame);

  // 900 rects inside innerFrame -> 901 nodes in card 0 + 900 nodes in card 1 = 1801 > LIMITS.nodes (1500)
  for (let i = 0; i < 900; i++) {
    const r = makeRect(host, innerFrame, `R_${i}`, 10, 10, (i % 50) * 12, Math.floor(i / 50) * 12);
    r.fills = [solidPaint(0.3, 0.5, 0.7)];
  }

  await assert.rejects(
    exportPackage(host.api, [outerFrame, innerFrame], signal),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked, `expected ExportBlocked, got ${(err as Error)?.name}: ${(err as Error)?.message}`);
      assert.equal(err.code, 'export.node-budget');
      assert.equal(err.hasHardBlockers, true);
      return true;
    },
  );
});

test('R3 Audit: Phase 2 CROP fallback does not double-count imageReferences against EXCHANGE_LIMITS.imageReferences', async () => {
  const photo = makePng(20, 20, 5);
  const fallbackPng = makePng(200, 200, 6);
  const anisoMat: [[number, number, number], [number, number, number]] = [[1, 0, 0], [0, 1.5, 0]];
  const host = makeHost(fallbackPng);
  const frame = makeFrame(host, 'Phase2ImageRefs', 2000, 2000);
  const hash = host.api.createImage(photo).hash;

  // 1) Faded group with 3500 image paints on one rect (counted once in Phase 2.5 audit)
  const manyFillsRect = makeRect(host, frame, 'ManyFills', 100, 100, 0, 0);
  manyFillsRect.fills = Array.from({ length: 3500 }, () => ({ type: 'IMAGE' as const, scaleMode: 'FILL' as const, imageHash: hash }));
  const overlapB = makeRect(host, frame, 'OverlapB', 100, 100, 20, 20);
  overlapB.fills = [solidPaint(1, 0, 0)];
  const fadedGroup = host.api.group([manyFillsRect, overlapB], frame);
  fadedGroup.name = 'FadedManyFills';
  fadedGroup.opacity = 0.5;
  fadedGroup.exportAsync = async () => fallbackPng;

  // 2) Nested FRAME failing CROP in Phase 2 with 1000 native image-filled children
  // Unique image paint refs across tree = 3500 + 1001 = 4501 <= 5000.
  // Double-counting in Phase 2.5 audit inflates to 5502 > 5000 -> false export.asset-budget!
  const cropFrame = host.api.createFrame();
  cropFrame.name = 'CropContainer';
  cropFrame.resize(200, 200);
  cropFrame.x = 300;
  cropFrame.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat }];
  cropFrame.exportAsync = async () => fallbackPng;
  for (let i = 0; i < 1000; i++) {
    const child = makeRect(host, cropFrame, `ImgChild_${i}`, 10, 10, (i % 20) * 10, Math.floor(i / 20) * 4);
    child.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  }
  frame.appendChild(cropFrame);

  const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.documents[0].slides[0].nodes.length, 2);
  assert.equal(res.diagnostics.filter(d => d.code === 'export.raster-fallback').length, 2);
});

test('R3 Audit: validateOnly images inside rasterized container do not trigger false export.asset-budget', async () => {
  const groupPng = makePng(150, 150, 500);
  const host = makeHost(groupPng);
  const frame = makeFrame(host, 'ValidateOnlyBudget', 2000, 2000);

  // 120 native small PNGs
  for (let i = 0; i < 120; i++) {
    const hash = host.api.createImage(makePng(10, 10, i + 1)).hash;
    const r = makeRect(host, frame, `Native_${i}`, 10, 10, (i % 20) * 12, Math.floor(i / 20) * 12);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  }

  // 9 distinct small PNGs inside 1 rasterized container (fadedGroup opacity 0.5)
  // Raw hashes = 129 > 128, but final emitted assets = 120 + 1 = 121 <= 128!
  const groupChildren: RectangleNode[] = [];
  for (let i = 0; i < 9; i++) {
    const hash = host.api.createImage(makePng(10, 10, 200 + i)).hash;
    const r = makeRect(host, frame, `InsideGroup_${i}`, 100, 100, i * 5, 300);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
    groupChildren.push(r);
  }
  const fadedGroup = host.api.group(groupChildren, frame);
  fadedGroup.name = 'FadedNineImages';
  fadedGroup.opacity = 0.5;
  fadedGroup.exportAsync = async () => groupPng;

  // Offer phase must NOT fail with export.asset-budget
  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(
        err instanceof ExportBlocked,
        `expected ExportBlocked soft offer, got ${(err as { name?: string; code?: string })?.name}(${(err as { code?: string })?.code})`,
      );
      assert.equal(err.hasHardBlockers, false, `expected soft fallback offer, got ${err.diagnostics.map(d => d.code)}`);
      assert.equal(err.fallbackCandidates.length, 1);
      assert.equal(err.fallbackCandidates[0].nodeId, fadedGroup.id);
      return true;
    },
  );

  // Apply phase must succeed with exactly 121 unique assets
  const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(decodeExchange(res.bytes).value.assets.length, 121);
});

test('R3 Audit: translucent GROUP opacity pushdown Case A — fill + CENTER stroke must offer export.group-opacity', async () => {
  const host = makeHost();
  const frame = makeFrame(host, 'PushdownCenterStroke');
  const r = makeRect(host, frame, 'FillAndCenterStroke', 120, 80, 20, 20);
  r.fills = [solidPaint(0.2, 0.5, 0.9)];
  r.strokes = [solidPaint(1, 0, 0)];
  r.strokeWeight = 8;
  r.strokeAlign = 'CENTER';
  const g = host.api.group([r], frame);
  g.name = 'FadedCenterStrokeGroup';
  g.opacity = 0.5;

  await assert.rejects(
    exportPackage(host.api, [frame], signal),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked, 'fill + CENTER stroke in translucent group must not push down opacity');
      assert.equal(err.hasHardBlockers, false);
      assert.equal(err.fallbackCandidates.length, 1);
      assert.equal(err.fallbackCandidates[0].code, 'export.group-opacity');
      assert.equal(err.fallbackCandidates[0].nodeId, g.id);
      return true;
    },
  );
});

test('R3 Audit: translucent GROUP opacity pushdown Case B — 0.3px overlap must offer export.group-opacity', async () => {
  const host = makeHost();
  const frame = makeFrame(host, 'PushdownSubpixelOverlap');
  const a = makeRect(host, frame, 'RectA', 100, 100, 0, 0);
  a.fills = [solidPaint(1, 0, 0)];
  const b = makeRect(host, frame, 'RectB', 100, 100, 99.7, 0);
  b.fills = [solidPaint(0, 0, 1)];
  const g = host.api.group([a, b], frame);
  g.name = 'FadedTinyOverlapGroup';
  g.opacity = 0.5;

  await assert.rejects(
    exportPackage(host.api, [frame], signal),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked, '0.3px overlapping children must not be treated as disjoint');
      assert.equal(err.hasHardBlockers, false);
      assert.equal(err.fallbackCandidates.length, 1);
      assert.equal(err.fallbackCandidates[0].code, 'export.group-opacity');
      assert.equal(err.fallbackCandidates[0].nodeId, g.id);
      return true;
    },
  );
});

test('R3 Audit: translucent GROUP opacity pushdown Case C — INNER_SHADOW and DROP_SHADOW(spread:2) must offer export.group-opacity', async () => {
  // Case C1: group (opacity 0.5) containing 1 RECTANGLE with solid fill + INNER_SHADOW
  {
    const host = makeHost();
    const frame = makeFrame(host, 'PushdownInnerShadow');
    const r = makeRect(host, frame, 'InnerShadowRect', 120, 80, 20, 20);
    r.fills = [solidPaint(0.3, 0.7, 0.4)];
    r.effects = [{
      type: 'INNER_SHADOW', visible: true, radius: 8, offset: { x: 2, y: 4 },
      spread: 0, blendMode: 'NORMAL', color: { r: 0, g: 0, b: 0, a: 0.5 },
    }];
    const g = host.api.group([r], frame);
    g.name = 'FadedInnerShadowGroup';
    g.opacity = 0.5;

    await assert.rejects(
      exportPackage(host.api, [frame], signal),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked);
        assert.equal(err.hasHardBlockers, false);
        assert.equal(err.fallbackCandidates.length, 1);
        assert.equal(err.fallbackCandidates[0].code, 'export.group-opacity', `expected export.group-opacity, got ${err.fallbackCandidates[0].code}`);
        assert.equal(err.fallbackCandidates[0].nodeId, g.id);
        return true;
      },
    );
  }

  // Case C2: group (opacity 0.5) containing 1 RECTANGLE with solid fill + DROP_SHADOW (spread: 2)
  {
    const host = makeHost();
    const frame = makeFrame(host, 'PushdownDropShadowSpread');
    const r = makeRect(host, frame, 'DropShadowSpreadRect', 120, 80, 20, 20);
    r.fills = [solidPaint(0.3, 0.7, 0.4)];
    r.effects = [{
      type: 'DROP_SHADOW', visible: true, radius: 8, offset: { x: 2, y: 4 },
      spread: 2, blendMode: 'NORMAL', showShadowBehindNode: true, color: { r: 0, g: 0, b: 0, a: 0.5 },
    }];
    const g = host.api.group([r], frame);
    g.name = 'FadedDropShadowGroup';
    g.opacity = 0.5;

    await assert.rejects(
      exportPackage(host.api, [frame], signal),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked);
        assert.equal(err.hasHardBlockers, false);
        assert.equal(err.fallbackCandidates.length, 1);
        assert.equal(err.fallbackCandidates[0].code, 'export.group-opacity', `expected export.group-opacity, got ${err.fallbackCandidates[0].code}`);
        assert.equal(err.fallbackCandidates[0].nodeId, g.id);
        return true;
      },
    );
  }
});

test('R3 Audit: uniform cornerRadius=0 + OUTSIDE stroke with ROUND/BEVEL falls back with export.stroke on RECTANGLE and nested FRAME', async () => {
  for (const join of ['ROUND', 'BEVEL'] as const) {
    // Leaf RECTANGLE
    {
      const host = makeHost();
      const frame = makeFrame(host, `RectOutside_${join}`);
      const r = makeRect(host, frame, `SharpOutsideRect_${join}`, 200, 100, 20, 20);
      r.cornerRadius = 0;
      r.fills = [solidPaint(0.2, 0.4, 0.8)];
      r.strokes = [solidPaint(1, 0, 0)];
      r.strokeWeight = 10;
      r.strokeAlign = 'OUTSIDE';
      r.strokeJoin = join;

      await assert.rejects(
        exportPackage(host.api, [frame], signal),
        (err: unknown) => {
          assert.ok(err instanceof ExportBlocked, `RECTANGLE OUTSIDE ${join} must fall back`);
          assert.equal(err.hasHardBlockers, false);
          assert.equal(err.fallbackCandidates.length, 1);
          assert.equal(err.fallbackCandidates[0].code, 'export.stroke');
          return true;
        },
      );
    }

    // Nested FRAME
    {
      const host = makeHost();
      const frame = makeFrame(host, `FrameOutside_${join}`);
      const nf = host.api.createFrame();
      nf.name = `SharpOutsideFrame_${join}`;
      nf.resize(200, 100);
      nf.x = 20;
      nf.y = 20;
      nf.cornerRadius = 0;
      nf.fills = [solidPaint(0.2, 0.4, 0.8)];
      nf.strokes = [solidPaint(1, 0, 0)];
      nf.strokeWeight = 10;
      nf.strokeAlign = 'OUTSIDE';
      nf.strokeJoin = join;
      frame.appendChild(nf);

      await assert.rejects(
        exportPackage(host.api, [frame], signal),
        (err: unknown) => {
          assert.ok(err instanceof ExportBlocked, `nested FRAME OUTSIDE ${join} must fall back`);
          assert.equal(err.hasHardBlockers, false);
          assert.equal(err.fallbackCandidates.length, 1);
          assert.equal(err.fallbackCandidates[0].code, 'export.stroke');
          return true;
        },
      );
    }
  }
});

test('R3 Guard: uniform cornerRadius=0 + OUTSIDE stroke with MITER exports natively on RECTANGLE and nested FRAME', async () => {
  const host = makeHost();
  const frame = makeFrame(host, 'OutsideMiterGuard');

  const r = makeRect(host, frame, 'SharpOutsideRectMiter', 200, 100, 20, 20);
  r.cornerRadius = 0;
  r.fills = [solidPaint(0.2, 0.4, 0.8)];
  r.strokes = [solidPaint(1, 0, 0)];
  r.strokeWeight = 10;
  r.strokeAlign = 'OUTSIDE';
  r.strokeJoin = 'MITER';

  const nf = host.api.createFrame();
  nf.name = 'SharpOutsideFrameMiter';
  nf.resize(200, 100);
  nf.x = 300;
  nf.y = 20;
  nf.cornerRadius = 0;
  nf.fills = [solidPaint(0.2, 0.4, 0.8)];
  nf.strokes = [solidPaint(1, 0, 0)];
  nf.strokeWeight = 10;
  nf.strokeAlign = 'OUTSIDE';
  nf.strokeJoin = 'MITER';
  frame.appendChild(nf);

  const res = await exportPackage(host.api, [frame], signal);
  const nodes = decodeExchange(res.bytes).value.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].kind, 'group');
  assert.equal(nodes[0].children[1].w, 210);
  assert.equal(nodes[0].children[1].h, 110);
  assert.equal(nodes[1].kind, 'group');
  assert.equal(nodes[1].children[1].w, 210);
  assert.equal(nodes[1].children[1].h, 110);
});

test('R3 Audit: DROP_SHADOW inside 45-degree rotated intermediate FRAME falls back with export.effect-transform', async () => {
  const host = makeHost();
  const rootFrame = makeFrame(host, 'RootZeroDeg', 1000, 1000);

  const rotatedFrame = host.api.createFrame();
  rotatedFrame.name = 'Rotated45Frame';
  rotatedFrame.resize(400, 400);
  const c = Math.cos(Math.PI / 4);
  const s = Math.sin(Math.PI / 4);
  rotatedFrame.relativeTransform = [[c, -s, 300], [s, c, 100]];
  rotatedFrame.fills = [];
  rootFrame.appendChild(rotatedFrame);

  const rect = makeRect(host, rotatedFrame, 'ShadowedRect', 120, 80, 40, 40);
  rect.fills = [solidPaint(0.2, 0.6, 0.9)];
  rect.effects = [{
    type: 'DROP_SHADOW',
    visible: true,
    radius: 8,
    offset: { x: 10, y: 0 },
    spread: 0,
    blendMode: 'NORMAL',
    showShadowBehindNode: true,
    color: { r: 0, g: 0, b: 0, a: 0.5 },
  }];

  await assert.rejects(
    exportPackage(host.api, [rootFrame], signal),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked, 'effect inside rotated intermediate FRAME must fall back');
      assert.equal(err.hasHardBlockers, false);
      assert.equal(err.fallbackCandidates.length, 1);
      assert.equal(err.fallbackCandidates[0].code, 'export.effect-transform');
      return true;
    },
  );
});

test('R3 Audit: gradientInBox accepts tight physical RADIAL gradient (10px on 2000x2000 box, normalized 0.005 < 0.01)', () => {
  const radial = {
    mode: 'RADIAL' as const,
    opacity: 1,
    start: [0.5, 0.5] as [number, number],
    end: [0.505, 0.5] as [number, number], // physical length = 10px >= 0.01, normalized = 0.005 < 0.01
    stops: [
      { position: 0, color: '#ffffff', opacity: 1 },
      { position: 1, color: '#000000', opacity: 1 },
    ],
  };
  const out = gradientInBox(radial, 2000, 2000, 2000, 2000, 0, 0, '/test');
  assert.deepEqual(out.start, [0.5, 0.5]);
  assert.deepEqual(out.end, [0.505, 0.5]);
});

test('R3 Audit: flushBlockers at exact 128 fallback candidates emits all 128 diagnostics with no export.more-errors', async () => {
  const host = makeHost();
  const frame = makeFrame(host, 'Exact128Fallbacks', 2000, 2000);

  for (let i = 0; i < 128; i++) {
    const r = makeRect(host, frame, `Ang_${i}`, 20, 20, (i % 16) * 25, Math.floor(i / 16) * 25);
    r.fills = [angularPaint()];
  }

  await assert.rejects(
    exportPackage(host.api, [frame], signal),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(err.hasHardBlockers, false);
      assert.equal(err.fallbackCandidates.length, 128);
      assert.equal(err.diagnostics.length, 128, `expected 128 diagnostics, got ${err.diagnostics.length}`);
      assert.equal(
        err.diagnostics.some(d => d.code === 'export.more-errors'),
        false,
        'exact 128 blockers must not truncate to 127 + export.more-errors',
      );
      return true;
    },
  );
});

test('R3 Audit: ABA mutation detection via page nodechange and api stylechange during async export throws export.stale-state', async () => {
  // 1) ABA mutation on nodechange during exportAsync (mutated then reverted to identical state)
  {
    const png = makePng(100, 100, 1);
    const host = makeHost(png);
    const frame = makeFrame(host, 'ABANodeChange', 800, 800);
    const ang = makeRect(host, frame, 'ABAAngular', 100, 100, 0, 0);
    ang.fills = [angularPaint()];
    ang.exportAsync = async () => {
      ang.x = 500;
      host.emitNodeChange([{ type: 'PROPERTY_CHANGE', id: ang.id, node: ang }]);
      ang.x = 0; // revert before exportAsync resolves (ABA!)
      host.emitNodeChange([{ type: 'PROPERTY_CHANGE', id: ang.id, node: ang }]);
      return png;
    };

    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' }),
      (err: unknown) =>
        err instanceof ExportBlocked &&
        err.hasHardBlockers &&
        err.diagnostics.some(d => d.code === 'export.stale-state'),
    );
  }

  // 2) stylechange event on api during exportAsync (no node property diff in snapshot)
  {
    const png = makePng(100, 100, 2);
    const host = makeHost(png);
    const frame = makeFrame(host, 'ABAStyleChange', 800, 800);
    const ang = makeRect(host, frame, 'StyleChangeAngular', 100, 100, 0, 0);
    ang.fills = [angularPaint()];
    ang.exportAsync = async () => {
      host.emitStyleChange([{ type: 'PROPERTY_CHANGE', id: 'S:style-1' }]);
      return png;
    };

    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' }),
      (err: unknown) =>
        err instanceof ExportBlocked &&
        err.hasHardBlockers &&
        err.diagnostics.some(d => d.code === 'export.stale-state'),
    );
  }
});

test('R3 Audit: discarded 40k-segment vector inside rasterized container does not poison document vector budget for 9k native vectors', async () => {
  const photo = makePng(100, 100, 15);
  const fallbackPng = makePng(200, 200, 16);
  const anisoMat: [[number, number, number], [number, number, number]] = [[1, 0, 0], [0, 1.5, 0]];

  // Subcase A: single 40,000-segment vector inside Phase 2 CROP-failed container + 5 valid native 1,800-segment vectors (9,000 total)
  {
    const host = makeHost(fallbackPng);
    const frame = makeFrame(host, 'Discarded40kSingleVec', 2000, 2000);
    const hash = host.api.createImage(photo).hash;

    const cropFrame = host.api.createFrame();
    cropFrame.name = 'CropFrameWith40kVec';
    cropFrame.resize(200, 200);
    cropFrame.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat }];
    cropFrame.exportAsync = async () => fallbackPng;
    makePolygonVector(host, cropFrame, 'Huge40kVec', 40_000);
    frame.appendChild(cropFrame);

    for (let i = 0; i < 5; i++) {
      const v = makePolygonVector(host, frame, `NativeVec_${i}`, 1800);
      v.x = 250 + i * 210;
    }

    // Offer phase: ONLY cropFrame should be a fallback candidate (all 5 native vectors remain native)
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked);
        assert.equal(err.hasHardBlockers, false);
        assert.equal(err.fallbackCandidates.length, 1, `only cropFrame should fall back, got ${err.fallbackCandidates.map(c => c.layerName)}`);
        assert.equal(err.fallbackCandidates[0].nodeId, cropFrame.id);
        return true;
      },
    );

    const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
    const nodes = decodeExchange(res.bytes).value.documents[0].slides[0].nodes;
    assert.equal(nodes.length, 6);
    assert.ok(nodes[0].kind === 'rect' && nodes[0].image, 'cropFrame must be rasterized');
    for (let i = 1; i <= 5; i++) {
      assert.equal(nodes[i].kind, 'vector', `NativeVec_${i - 1} must remain native vector`);
    }
  }

  // Subcase B: 20 valid 2,000-segment vectors (40,000 total) inside Phase 2 CROP-failed container + 5 valid native 1,800-segment vectors (9,000 total)
  {
    const host = makeHost(fallbackPng);
    const frame = makeFrame(host, 'Discarded40kContainerVecs', 2000, 2000);
    const hash = host.api.createImage(photo).hash;

    const cropFrame = host.api.createFrame();
    cropFrame.name = 'CropFrameWith20x2kVecs';
    cropFrame.resize(200, 200);
    cropFrame.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat }];
    cropFrame.exportAsync = async () => fallbackPng;
    for (let i = 0; i < 20; i++) {
      makePolygonVector(host, cropFrame, `InnerVec_${i}`, 2000);
    }
    frame.appendChild(cropFrame);

    for (let i = 0; i < 5; i++) {
      const v = makePolygonVector(host, frame, `NativeVecB_${i}`, 1800);
      v.x = 250 + i * 210;
    }

    const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
    const nodes = decodeExchange(res.bytes).value.documents[0].slides[0].nodes;
    assert.equal(nodes.length, 6);
    assert.ok(nodes[0].kind === 'rect' && nodes[0].image, 'cropFrame must be rasterized');
    for (let i = 1; i <= 5; i++) {
      assert.equal(nodes[i].kind, 'vector', `NativeVecB_${i - 1} must remain native vector`);
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Adversarial Review Cycle #1 Regression Tests
// ---------------------------------------------------------------------------

test('R3 Review P1-1: Phase 2 CROP fallback imageReferences does NOT double-count even when Figma clones Paint objects on every read', async () => {
  const photo = makePng(20, 20, 51);
  const fallbackPng = makePng(200, 200, 52);
  const anisoMat: [[number, number, number], [number, number, number]] = [[1, 0, 0], [0, 1.5, 0]];
  const host = makeHost(fallbackPng);
  // Simulate live Figma Plugin API returning fresh shallow-cloned Paint arrays/objects on every getter read
  host.faults.clonePaints = true;

  const frame = makeFrame(host, 'ClonedPaintsPhase2', 2000, 2000);
  const hash = host.api.createImage(photo).hash;

  // Faded group with 3500 image paints on one rect
  const manyFillsRect = makeRect(host, frame, 'ManyFillsCloned', 100, 100, 0, 0);
  manyFillsRect.fills = Array.from({ length: 3500 }, () => ({ type: 'IMAGE' as const, scaleMode: 'FILL' as const, imageHash: hash }));
  const overlapB = makeRect(host, frame, 'OverlapCloned', 100, 100, 20, 20);
  overlapB.fills = [solidPaint(1, 0, 0)];
  const fadedGroup = host.api.group([manyFillsRect, overlapB], frame);
  fadedGroup.name = 'FadedManyCloned';
  fadedGroup.opacity = 0.5;
  fadedGroup.exportAsync = async () => fallbackPng;

  // Nested FRAME failing CROP in Phase 2 with 1000 native image-filled children (including hidden paint at index 0!)
  const cropFrame = host.api.createFrame();
  cropFrame.name = 'CropCloned';
  cropFrame.resize(200, 200);
  cropFrame.x = 300;
  cropFrame.fills = [
    { type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1, visible: false },
    { type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat },
  ];
  cropFrame.exportAsync = async () => fallbackPng;
  for (let i = 0; i < 1000; i++) {
    const child = makeRect(host, cropFrame, `ClonedImg_${i}`, 10, 10, (i % 20) * 10, Math.floor(i / 20) * 4);
    child.fills = [
      { type: 'SOLID', color: { r: 1, g: 1, b: 1 }, opacity: 1, visible: false },
      { type: 'IMAGE', scaleMode: 'FILL', imageHash: hash },
    ];
  }
  frame.appendChild(cropFrame);

  // Total unique paint refs = 3500 + 1001 = 4501 <= 5000 (with WeakSet<Paint> + clonePaints, this would double-count to 5502!)
  const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.documents[0].slides[0].nodes.length, 2);
  assert.equal(res.diagnostics.filter(d => d.code === 'export.raster-fallback').length, 2);
});

test('R3 Review P1-2: clipped rootFrame (single AND nested [outer, inner]) places overflowing fallback at unclipped bbox (200x100)', async () => {
  const fullPng = makePng(200, 100, 71);
  const host = makeHost(fullPng);

  const outerFrame = makeFrame(host, 'OuterUnclipped', 800, 800);
  outerFrame.clipsContent = false;

  const innerFrame = host.api.createFrame();
  innerFrame.name = 'InnerClipped';
  innerFrame.resize(400, 400);
  innerFrame.x = 100;
  innerFrame.y = 100;
  innerFrame.clipsContent = true;
  innerFrame.fills = [solidPaint(0.1, 0.1, 0.2)];
  outerFrame.appendChild(innerFrame);

  // Overflowing angular child: unclipped bbox is 200x100 at (300, 50) inside innerFrame (400x400),
  // so absoluteRenderBounds is clipped to 100x100 while exportAsync returns full 200x100!
  const ang = makeRect(host, innerFrame, 'OverflowAngular', 200, 100, 300, 50);
  ang.fills = [angularPaint()];
  Object.defineProperty(ang, 'absoluteRenderBounds', {
    get() {
      const t = this.absoluteTransform;
      return { x: t[0][2], y: t[1][2], width: 100, height: 100 };
    },
    configurable: true,
  });
  ang.exportAsync = async () => fullPng;

  // 1) Single clipped rootFrame selection [innerFrame]
  const singleRes = await exportPackage(host.api, [innerFrame], signal, undefined, { rasterFallback: 'apply' });
  const singleNode = decodeExchange(singleRes.bytes).value.documents[0].slides[0].nodes[0];
  assert.equal(singleNode.kind, 'rect');
  assert.equal(singleNode.w, 200, 'clipped rootFrame must use unclipped bbox width 200, not squished 100');
  assert.equal(singleNode.h, 100);

  // 2) Nested selection [outerFrame, innerFrame]
  const nestedRes = await exportPackage(host.api, [outerFrame, innerFrame], signal, undefined, { series: false, rasterFallback: 'apply' });
  const nestedDocs = decodeExchange(nestedRes.bytes).value.documents;
  const card0Inner = nestedDocs[0].slides[0].nodes.find(n => n.name === 'InnerClipped');
  assert.ok(card0Inner && card0Inner.kind === 'group');
  const card0Ang = card0Inner.children.find(n => n.name === 'OverflowAngular');
  const card1Ang = nestedDocs[1].slides[0].nodes.find(n => n.name === 'OverflowAngular');
  assert.ok(card0Ang && card0Ang.kind === 'rect' && card0Ang.image);
  assert.ok(card1Ang && card1Ang.kind === 'rect' && card1Ang.image);
  assert.equal(card0Ang.w, 200, 'card 0 overflowing fallback must have unclipped width 200');
  assert.equal(card0Ang.h, 100);
  assert.equal(card1Ang.w, 200, 'card 1 overflowing fallback must have unclipped width 200');
  assert.equal(card1Ang.h, 100);
});

test('R3 Review P2-1: nested cropFrame (Phase 2 fallback) containing 129 distinct FILL PNGs succeeds with 1 final asset', async () => {
  const cropPhoto = makePng(40, 40, 1);
  const fallbackPng = makePng(200, 200, 2);
  const anisoMat: [[number, number, number], [number, number, number]] = [[1, 0, 0], [0, 1.5, 0]];
  const host = makeHost(fallbackPng);
  const frame = makeFrame(host, 'TentativeContainer129', 2000, 2000);
  const cropHash = host.api.createImage(cropPhoto).hash;

  const cropFrame = host.api.createFrame();
  cropFrame.name = 'CropContainer129';
  cropFrame.resize(200, 200);
  cropFrame.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: cropHash, imageTransform: anisoMat }];
  cropFrame.exportAsync = async () => fallbackPng;
  for (let i = 0; i < 129; i++) {
    const childPng = makePng(10, 10, 100 + i);
    const childHash = host.api.createImage(childPng).hash;
    const r = makeRect(host, cropFrame, `ChildPng_${i}`, 10, 10, (i % 15) * 12, Math.floor(i / 15) * 12);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: childHash }];
  }
  frame.appendChild(cropFrame);

  // Offer phase must return soft fallback offer (NOT hard export.asset-budget in Phase 1!)
  let consentToken: string | undefined;
  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(err.hasHardBlockers, false, `expected soft fallback offer, got ${err.diagnostics.map(d => d.code)}`);
      assert.equal(err.fallbackCandidates.length, 1);
      assert.equal(err.fallbackCandidates[0].nodeId, cropFrame.id);
      consentToken = err.consentToken;
      return true;
    },
  );

  // Confirmed export succeeds with 1 final asset (cropFrame's fallback PNG)
  const res = await exportPackage(host.api, [frame], signal, undefined, {
    rasterFallback: { approvedFingerprint: consentToken! },
  });
  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.assets.length, 1);
  assert.equal(decoded.documents[0].slides[0].nodes.length, 1);
});

test('R3 Review P2-3 contract guard: document runs budget includes list paragraphs (matching src/exchange/model.mjs:122)', async () => {
  // 4 text layers * (2000 styled runs + 1500 list paragraphs) = 14,000 <= 16,000 -> succeeds
  // 5 text layers * (2000 styled runs + 1500 list paragraphs) = 17,500 > 16,000 -> ExportBlocked('export.text-size')
  const buildLayers = (count: number) => {
    const host = makeHost();
    const frame = makeFrame(host, `RunsBudget_${count}`, 2000, 2000);
    // 1500 lines of "ab" (4499 UTF-16 chars, 1500 paragraphs, 2000 styled runs within 4000 runsPerLayer)
    const chars = Array.from({ length: 1500 }, () => 'ab').join('\n');
    const segs = Array.from({ length: 2000 }, (_, i) => ({
      start: i * 2,
      end: i * 2 + 2,
      fontName: { family: 'Inter', style: i % 2 === 0 ? 'Regular' : 'Bold' },
      fontSize: 12,
      fills: [solidPaint(1, 1, 1)],
      lineHeight: { unit: 'AUTO' as const },
      letterSpacing: { unit: 'PIXELS' as const, value: 0 },
      textDecoration: 'NONE' as const,
      textCase: 'ORIGINAL' as const,
    }));
    const listSeg = [{ start: 0, end: chars.length, listOptions: { type: 'UNORDERED' }, indentation: 1 }];
    for (let i = 0; i < count; i++) {
      const t = host.api.createText();
      t.name = `ListText_${i}`;
      t.fontName = { family: 'Inter', style: 'Regular' };
      t.characters = chars;
      t.textAutoResize = 'NONE';
      t.resize(200, 100);
      t.y = i * 110;
      t.fills = [solidPaint(1, 1, 1)];
      t.listRanges = [{ start: 0, end: chars.length, listOptions: { type: 'UNORDERED' }, listSpacing: 0, indentation: 1 }];
      t.getStyledTextSegments = (fields: readonly string[]) =>
        fields.length === 1 && fields[0] === 'listOptions' ? listSeg as unknown as StyledTextSegment[] : segs as unknown as StyledTextSegment[];
      frame.appendChild(t);
    }
    return { host, frame };
  };

  // 4 * 3500 = 14,000 <= 16,000 -> succeeds
  const ok4 = buildLayers(4);
  const res4 = await exportPackage(ok4.host.api, [ok4.frame], signal);
  assert.equal(decodeExchange(res4.bytes).usage.runs, 14_000);

  // 5 * 3500 = 17,500 > 16,000 -> rejected with ExportBlocked('export.text-size')
  const over5 = buildLayers(5);
  await assert.rejects(
    exportPackage(over5.host.api, [over5.frame], signal),
    (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.code === 'export.text-size',
  );
});

test('R3 Review P3-8: trailing async nodechange fired on next tick after final exportAsync throws export.stale-state', async () => {
  const png = makePng(100, 100, 88);
  const host = makeHost(png);
  const frame = makeFrame(host, 'TrailingTickABA', 800, 800);
  const ang = makeRect(host, frame, 'TrailingAngular', 100, 100, 0, 0);
  ang.fills = [angularPaint()];
  ang.exportAsync = async () => {
    // Schedule an asynchronous nodechange on the next macrotask tick AFTER exportAsync resolves,
    // which lands before/during the trailing `await tick()` barrier prior to encoder.encode().
    setTimeout(() => {
      host.emitNodeChange([{ type: 'PROPERTY_CHANGE', id: ang.id, node: ang }]);
    }, 0);
    return png;
  };

  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' }),
    (err: unknown) =>
      err instanceof ExportBlocked &&
      err.hasHardBlockers &&
      err.diagnostics.some(d => d.code === 'export.stale-state'),
  );
});

// ---------------------------------------------------------------------------
// 5. Adversarial Review Cycle #2 Regression Tests
// ---------------------------------------------------------------------------

test('R3 Review2 P2-1: clipping ancestor ABOVE selected innerFrame still places overflowing fallback at unclipped 200x100 on BOTH cards', async () => {
  const fullPng = makePng(200, 100, 171);
  const host = makeHost(fullPng);

  const outerFrame = makeFrame(host, 'OuterClipped400', 400, 400);
  outerFrame.clipsContent = true;

  const innerFrame = host.api.createFrame();
  innerFrame.name = 'InnerUnclipped400';
  innerFrame.resize(400, 400);
  innerFrame.x = 0;
  innerFrame.y = 0;
  innerFrame.clipsContent = false;
  innerFrame.fills = [solidPaint(0.1, 0.1, 0.2)];
  outerFrame.appendChild(innerFrame);

  // Overflowing angular child: unclipped bbox is 200x100 at (300, 50), clipped by outerFrame to 100x100 in absoluteRenderBounds
  const ang = makeRect(host, innerFrame, 'OuterClippedAngular', 200, 100, 300, 50);
  ang.fills = [angularPaint()];
  Object.defineProperty(ang, 'absoluteRenderBounds', {
    get() {
      const t = this.absoluteTransform;
      return { x: t[0][2], y: t[1][2], width: 100, height: 100 };
    },
    configurable: true,
  });
  ang.exportAsync = async () => fullPng;

  const res = await exportPackage(host.api, [outerFrame, innerFrame], signal, undefined, { series: false, rasterFallback: 'apply' });
  const docs = decodeExchange(res.bytes).value.documents;
  assert.equal(docs.length, 2);
  const card0Inner = docs[0].slides[0].nodes.find(n => n.name === 'InnerUnclipped400');
  assert.ok(card0Inner && card0Inner.kind === 'group');
  const card0Ang = card0Inner.children.find(n => n.name === 'OuterClippedAngular');
  const card1Ang = docs[1].slides[0].nodes.find(n => n.name === 'OuterClippedAngular');
  assert.ok(card0Ang && card0Ang.kind === 'rect' && card0Ang.image);
  assert.ok(card1Ang && card1Ang.kind === 'rect' && card1Ang.image);
  assert.equal(card0Ang.w, 200, 'card 0 must place at unclipped 200px width');
  assert.equal(card0Ang.h, 100);
  assert.equal(card1Ang.w, 200, 'card 1 (innerFrame with clipsContent:false under clipped outerFrame) must place at unclipped 200px width');
  assert.equal(card1Ang.h, 100);
});

test('R3 Review2 P2-2: VECTOR explicit region image fills never double-count imageReferences across Phase 0 and Phase 2.5 audit', async () => {
  const photo = makePng(20, 20, 181);
  const fallbackPng = makePng(200, 200, 182);
  const anisoMat: [[number, number, number], [number, number, number]] = [[1, 0, 0], [0, 1.5, 0]];

  const sqVerts = (ox: number, oy: number, s: number) => [
    { x: ox, y: oy }, { x: ox + s, y: oy }, { x: ox + s, y: oy + s }, { x: ox, y: oy + s },
  ];
  const sqSegs = (off: number) => [
    { start: off, end: off + 1 }, { start: off + 1, end: off + 2 },
    { start: off + 2, end: off + 3 }, { start: off + 3, end: off },
  ];

  // Case 1: 1000 single-region VECTORs with BOTH node.fills=[imgA] AND regions[0].fills=[imgA] inside Phase 2 cropFrame + 3500 faded refs -> 4501 <= 5000
  {
    const host = makeHost(fallbackPng);
    host.faults.clonePaints = true;
    const frame = makeFrame(host, 'VecRegionCase1', 2000, 2000);
    const hash = host.api.createImage(photo).hash;
    const imgPaint: ImagePaint = { type: 'IMAGE', scaleMode: 'FILL', imageHash: hash };

    const many = makeRect(host, frame, 'ManyFills', 100, 100, 0, 0);
    many.fills = Array.from({ length: 3500 }, () => ({ ...imgPaint }));
    const ov = makeRect(host, frame, 'Ov', 100, 100, 20, 20);
    ov.fills = [solidPaint(1, 0, 0)];
    const fg = host.api.group([many, ov], frame);
    fg.opacity = 0.5;
    fg.exportAsync = async () => fallbackPng;

    const cropFrame = host.api.createFrame();
    cropFrame.name = 'CropVec1';
    cropFrame.resize(200, 200);
    cropFrame.x = 300;
    cropFrame.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat }];
    cropFrame.exportAsync = async () => fallbackPng;
    for (let i = 0; i < 1000; i++) {
      const v = host.api.createVector();
      v.name = `Vec_${i}`;
      v.resize(20, 20);
      v.fills = [{ ...imgPaint }];
      v.vectorNetwork = {
        vertices: sqVerts(0, 0, 20),
        segments: sqSegs(0),
        regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2, 3]], fills: [{ ...imgPaint }] }],
      };
      cropFrame.appendChild(v);
    }
    frame.appendChild(cropFrame);

    const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
    assert.equal(res.diagnostics.filter(d => d.code === 'export.raster-fallback').length, 2);
  }

  // Cases 2 & 3: multi-region VECTORs mixing inherited node.fills + explicit region.fills + differing rawIndex ([hiddenSolid, imgA])
  {
    const host = makeHost(fallbackPng);
    host.faults.clonePaints = true;
    const frame = makeFrame(host, 'VecRegionCases23', 2000, 2000);
    const hash = host.api.createImage(photo).hash;
    const imgPaint: ImagePaint = { type: 'IMAGE', scaleMode: 'FILL', imageHash: hash };
    const hiddenSolid: SolidPaint = { type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1, visible: false };

    // 4500 refs in faded group -> leaves 500 budget for cropFrame (1 CROP + 400 multi-region vectors = 401 <= 500;
    // any double-count on regions would add +400/+800 -> > 5000!)
    const many = makeRect(host, frame, 'Many4500', 100, 100, 0, 0);
    many.fills = Array.from({ length: 4500 }, () => ({ ...imgPaint }));
    const ov = makeRect(host, frame, 'Ov23', 100, 100, 20, 20);
    ov.fills = [solidPaint(1, 0, 0)];
    const fg = host.api.group([many, ov], frame);
    fg.opacity = 0.5;
    fg.exportAsync = async () => fallbackPng;

    const cropFrame = host.api.createFrame();
    cropFrame.name = 'CropVec23';
    cropFrame.resize(200, 200);
    cropFrame.x = 300;
    cropFrame.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: hash, imageTransform: anisoMat }];
    cropFrame.exportAsync = async () => fallbackPng;

    // 200 Case 2 vectors (region 0 inherits node.fills=[imgA], region 1 explicit=[imgA], region 2=[solidRed])
    for (let i = 0; i < 200; i++) {
      const v = host.api.createVector();
      v.name = `VecCase2_${i}`;
      v.resize(100, 20);
      v.fills = [{ ...imgPaint }];
      v.vectorNetwork = {
        vertices: [...sqVerts(0, 0, 20), ...sqVerts(30, 0, 20), ...sqVerts(60, 0, 20)],
        segments: [...sqSegs(0), ...sqSegs(4), ...sqSegs(8)],
        regions: [
          { windingRule: 'NONZERO', loops: [[0, 1, 2, 3]] },
          { windingRule: 'NONZERO', loops: [[4, 5, 6, 7]], fills: [{ ...imgPaint }] },
          { windingRule: 'NONZERO', loops: [[8, 9, 10, 11]], fills: [solidPaint(1, 0, 0)] },
        ],
      };
      cropFrame.appendChild(v);
    }

    // 200 Case 3 vectors (region 0=[imgA] rawIndex 0, region 1=[hiddenSolid, imgA] rawIndex 1, region 2=[solidBlue])
    for (let i = 0; i < 200; i++) {
      const v = host.api.createVector();
      v.name = `VecCase3_${i}`;
      v.resize(100, 20);
      v.fills = [solidPaint(0, 1, 0)];
      v.vectorNetwork = {
        vertices: [...sqVerts(0, 0, 20), ...sqVerts(30, 0, 20), ...sqVerts(60, 0, 20)],
        segments: [...sqSegs(0), ...sqSegs(4), ...sqSegs(8)],
        regions: [
          { windingRule: 'NONZERO', loops: [[0, 1, 2, 3]], fills: [{ ...imgPaint }] },
          { windingRule: 'NONZERO', loops: [[4, 5, 6, 7]], fills: [{ ...hiddenSolid }, { ...imgPaint }] },
          { windingRule: 'NONZERO', loops: [[8, 9, 10, 11]], fills: [solidPaint(0, 0, 1)] },
        ],
      };
      cropFrame.appendChild(v);
    }
    frame.appendChild(cropFrame);

    const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
    assert.equal(res.diagnostics.filter(d => d.code === 'export.raster-fallback').length, 2);
  }
});

test('R3 Review2 P2-3: clipped overflowing fallback deduping against existing 200x100 PNG at 128-asset budget succeeds', async () => {
  const shared200x100 = makePng(200, 100, 222);
  const host = makeHost(shared200x100);
  const frame = makeFrame(host, 'ClippedBudget128', 400, 400);
  frame.clipsContent = true;

  // 127 distinct 10x10 native assets
  for (let i = 0; i < 127; i++) {
    const hash = host.api.createImage(makePng(10, 10, 300 + i)).hash;
    const r = makeRect(host, frame, `Small128_${i}`, 10, 10, (i % 20) * 12, Math.floor(i / 20) * 12);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  }
  // 128th native asset is shared200x100
  const hash200 = host.api.createImage(shared200x100).hash;
  const native200 = makeRect(host, frame, 'Native200x100', 200, 100, 0, 200);
  native200.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash200 }];

  // Overflowing fallback ang: unclipped 200x100 at (300, 50), clipped render bounds 100x100,
  // exportAsync returns shared200x100 (matching 128th native asset -> final assets = 128!)
  const ang = makeRect(host, frame, 'OverflowDedup200', 200, 100, 300, 50);
  ang.fills = [angularPaint()];
  Object.defineProperty(ang, 'absoluteRenderBounds', {
    get() {
      const t = this.absoluteTransform;
      return { x: t[0][2], y: t[1][2], width: 100, height: 100 };
    },
    configurable: true,
  });
  let calls = 0;
  ang.exportAsync = async () => { calls++; return shared200x100; };

  const res = await exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' });
  assert.equal(calls, 1, 'clipped overflowing fallback deduping against existing 200x100 asset must not be falsely blocked');
  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.assets.length, 128);
  const fbNode = decoded.documents[0].slides[0].nodes.find(n => n.name === 'OverflowDedup200');
  assert.ok(fbNode && fbNode.kind === 'rect' && fbNode.image);
  assert.equal(fbNode.w, 200);
  assert.equal(fbNode.h, 100);
});
