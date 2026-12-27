import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { cropTransform } from '../../../src/exchange/image-crop.mjs';
import { decodeExchange, EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
import { inspectStaticGif } from '../../../src/exchange/gif.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { inspectWebP } from '../../../src/exchange/webp.mjs';
import { planKartochnayaImport, projectExchangeAffine, stageKartochnayaDocuments } from '../../../src/exchange/adapters/kartochnaya-import.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../../../src/exchange/adapters/kartochnaya-export.mjs';
import { exportPackage, ExportBlocked } from '../src/export.ts';
import { applyImport } from '../src/import.ts';
import { planImport } from '../src/preflight.ts';
import { decodeRaster } from '../src/raster.ts';
import { CLIP_TEXT_BOX } from '../src/text-box.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };
const photoPath = (name: string) => new URL('./photos/' + name, import.meta.url);

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const solidPaint = (r: number, g: number, b: number, opacity = 1): SolidPaint => ({
  type: 'SOLID', color: { r, g, b }, opacity,
});

const angularPaint = (): GradientPaint => ({
  type: 'GRADIENT_ANGULAR',
  opacity: 1,
  gradientTransform: [[1, 0, 0], [0, 1, 0]],
  gradientStops: [
    { position: 0, color: { r: 1, g: 0.2, b: 0, a: 1 } },
    { position: 1, color: { r: 0, g: 0.3, b: 1, a: 1 } },
  ],
});

const linearPaint = (r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): GradientPaint => ({
  type: 'GRADIENT_LINEAR',
  opacity: 1,
  gradientTransform: [[1, 0, 0], [0, 1, 0]],
  gradientStops: [
    { position: 0, color: { r: r1, g: g1, b: b1, a: 1 } },
    { position: 1, color: { r: r2, g: g2, b: b2, a: 1 } },
  ],
});

const invert2x3 = ([[a, b, x], [c, d, y]]: [[number, number, number], [number, number, number]]) => {
  const det = a * d - b * c;
  return [[d / det, -b / det, (b * y - d * x) / det], [-c / det, a / det, (c * x - a * y) / det]] as [[number, number, number], [number, number, number]];
};

function makePng(width: number, height: number, seed = 1) {
  const png = new PNG({ width, height });
  png.data[0] = seed & 255;
  png.data[1] = (seed >> 8) & 255;
  png.data[2] = (seed >> 16) & 255;
  png.data[3] = 255;
  return new Uint8Array(PNG.sync.write(png, { deflateLevel: 1 }));
}

function makeStaticGif(width: number, height: number, comment = ''): Uint8Array {
  const out: number[] = [];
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
  const packed: number[] = [];
  let bitBuf = 0, bitCount = 0;
  const emit = (code: number, w: number) => {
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
  if (!info) throw new Error('unable to inspect image');
  return (info.orientation ?? 1) >= 5 ? { width: info.height, height: info.width } : { width: info.width, height: info.height };
}

function makeHost(fallbackPng: Uint8Array) {
  return mockHost({
    imageBytes: fallbackPng,
    imageDimensions: inspectDimensions,
    fontNames: [
      { family: 'Inter', style: 'Regular' },
      { family: 'Inter', style: 'Bold' },
      { family: 'Roboto', style: 'Regular' },
    ],
  });
}

function rigidMatrix(deg: number, x: number, y: number, flipY = false): [[number, number, number], [number, number, number]] {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  const fy = flipY ? -1 : 1;
  return [[c, -s * fy, x], [s, c * fy, y]];
}

function deepSceneFingerprint(nodes: readonly SceneNode[]): string {
  const visit = (n: SceneNode): unknown => ({
    id: n.id,
    type: n.type,
    name: n.name,
    visible: n.visible,
    locked: n.locked,
    width: n.width,
    height: n.height,
    relativeTransform: n.relativeTransform,
    opacity: 'opacity' in n ? n.opacity : undefined,
    fills: 'fills' in n ? (typeof n.fills === 'symbol' ? '$mixed' : n.fills) : undefined,
    strokes: 'strokes' in n ? n.strokes : undefined,
    characters: n.type === 'TEXT' ? n.characters : undefined,
    children: 'children' in n ? n.children.map(visit) : undefined,
  });
  return JSON.stringify(nodes.map(visit));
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

// ---------------------------------------------------------------------------
// 1. Deterministic 64-Seed Generative Suite
// ---------------------------------------------------------------------------

test('C8.2-R3 64-seed deterministic generative suite verifies strict invariants & full round-trip', async () => {
  const png64 = makePng(64, 48, 1);
  const png64b = makePng(64, 48, 2);
  const png512 = makePng(512, 342, 3);
  const webp512 = new Uint8Array(await readFile(photoPath('opaque.webp')));
  const jpegExif6 = new Uint8Array(await readFile(photoPath('orientation-6.jpg')));
  const gif512 = makeStaticGif(512, 342, 'gen-512');
  const gif64Pool = Array.from({ length: 6 }, (_, i) => makeStaticGif(64, 48, `gen-64-${i}`));
  const fbPngPool = Array.from({ length: 8 }, (_, i) => makePng(100 + i * 8, 80 + i * 4, 300 + i));

  const normalizeRaster = async (src: { width: number; height: number }) =>
    src.width === 512 && src.height === 342 ? png512 : png64;

  const facesMap = new Map([
    [JSON.stringify(['Inter', 'Regular']), { family: 'Inter', weight: '400', style: 'normal' }],
    [JSON.stringify(['Inter', 'Bold']), { family: 'Inter', weight: '700', style: 'normal' }],
    [JSON.stringify(['Roboto', 'Regular']), { family: 'Roboto', weight: '400', style: 'normal' }],
  ]);

  let totalExportedSeeds = 0;
  let totalRoundTrippedDocs = 0;
  let totalFallbackSeeds = 0;
  let totalAbaCaught = 0;
  let totalStaleConsentCaught = 0;
  let totalHiddenBlocked = 0;

  for (let seed = 1; seed <= 64; seed++) {
    const rand = mulberry32(seed * 7919 + 17);
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
    const host = makeHost(fbPngPool[0]);

    const imgHashPng = host.api.createImage(png64).hash;
    const imgHashPng2 = host.api.createImage(png64b).hash;
    const imgHashWebp = host.api.createImage(webp512).hash;
    const imgHashJpeg6 = host.api.createImage(jpegExif6).hash;
    const imgHashGif512 = host.api.createImage(gif512).hash;
    const imgHashGifs = gif64Pool.map(b => host.api.createImage(b).hash);

    const angles = [0, 90, 180, 270, 30, -17];
    const exportCalls = new Map<string, number>();
    const trackedFallbackNodes = new Set<SceneNode>();
    let expectHiddenBlocker = false;

    const addDiverseLayer = (parent: FrameNode | GroupNode, idx: number, allowFallback: boolean, allowHidden: boolean) => {
      const kindIdx = Math.floor(rand() * 14);
      const x = 20 + (idx % 5) * 160;
      const y = 20 + Math.floor(idx / 5) * 140;
      const deg = pick(angles);
      const flipY = rand() < 0.2;
      const fbPng = fbPngPool[(seed + idx) % fbPngPool.length];

      const wireFallback = (n: SceneNode) => {
        trackedFallbackNodes.add(n);
        n.exportAsync = async () => {
          exportCalls.set(n.id, (exportCalls.get(n.id) ?? 0) + 1);
          return fbPng;
        };
      };

      if (kindIdx === 0) {
        // Native solid/gradient rect with rotation/reflection
        const r = host.api.createRectangle();
        r.name = `Rect_${seed}_${idx}`;
        r.resize(110, 80);
        r.relativeTransform = rigidMatrix(deg, x, y, flipY);
        r.cornerRadius = rand() < 0.5 ? 12 : 0;
        r.fills = [rand() < 0.5 ? solidPaint(rand(), rand(), rand()) : linearPaint(1, 0, 0, 0, 0, 1)];
        parent.appendChild(r);
        return r;
      }
      if (kindIdx === 1) {
        // Normalized image rect (GIF / WebP / EXIF-6 JPEG / PNG) + optional rotated FILL or CROP
        const r = host.api.createRectangle();
        r.name = `Photo_${seed}_${idx}`;
        r.resize(120, 90);
        r.relativeTransform = rigidMatrix(deg, x, y, false);
        const h = pick([imgHashPng, imgHashPng2, imgHashWebp, imgHashJpeg6, imgHashGif512, ...imgHashGifs]);
        if (rand() < 0.35) {
          const mat = cropTransform(
            { w: 120, h: 90, x: 0, y: 0, zoom: 1.2, rotation: 0, flipX: false, flipY: false, mode: 'crop' },
            { w: 120, h: 90 },
            h === imgHashWebp || h === imgHashJpeg6 || h === imgHashGif512 ? { width: 512, height: 342 } : { width: 64, height: 48 },
          );
          r.fills = [{ type: 'IMAGE', scaleMode: 'CROP', imageHash: h, imageTransform: invert2x3(mat) }];
        } else {
          r.fills = [{ type: 'IMAGE', scaleMode: rand() < 0.5 ? 'FILL' : 'FIT', imageHash: h, rotation: rand() < 0.3 ? 90 : 0 }];
        }
        parent.appendChild(r);
        return r;
      }
      if (kindIdx === 2) {
        // Angular gradient fallback rect (or native if !allowFallback)
        const r = host.api.createRectangle();
        r.name = `Angular_${seed}_${idx}`;
        r.resize(100, 80);
        r.x = x;
        r.y = y;
        r.fills = [allowFallback ? angularPaint() : solidPaint(0.3, 0.7, 0.5)];
        if (allowFallback) wireFallback(r);
        parent.appendChild(r);
        return r;
      }
      if (kindIdx === 3) {
        // Ellipse: normal, donut arc, or tiny 1x1
        const e = host.api.createEllipse();
        e.name = `Ellipse_${seed}_${idx}`;
        const sub = idx % 3;
        if (sub === 0) {
          e.resize(90, 90);
          e.arcData = { startingAngle: 0, endingAngle: Math.PI * 2, innerRadius: 0.45 };
        } else if (sub === 1) {
          e.resize(1, 1);
        } else {
          e.resize(80, 60);
        }
        e.relativeTransform = rigidMatrix(deg, x, y, false);
        e.fills = [solidPaint(0.8, 0.4, 0.2)];
        parent.appendChild(e);
        return e;
      }
      if (kindIdx === 4) {
        // Vector: multi-region same paint or multi-color regions or branched stroke
        const v = host.api.createVector();
        v.name = `Vector_${seed}_${idx}`;
        v.resize(140, 80);
        v.x = x;
        v.y = y;
        if (idx % 2 === 0) {
          v.vectorNetwork = {
            vertices: [...squareVertices(0, 0, 50), ...squareVertices(70, 0, 50)],
            segments: [...squareSegments(0), ...squareSegments(4)],
            regions: [
              { windingRule: 'NONZERO', loops: [[0, 1, 2, 3]], fills: [solidPaint(0.2, 0.6, 0.9)] },
              { windingRule: 'NONZERO', loops: [[4, 5, 6, 7]], fills: [solidPaint(0.2, 0.6, 0.9)] },
            ],
          };
          v.fills = [solidPaint(0.2, 0.6, 0.9)];
        } else {
          v.vectorNetwork = {
            vertices: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 80, y: 0 }, { x: 40, y: 60 }],
            segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 1, end: 3 }],
            regions: [],
          };
          v.fills = [];
          v.strokes = [solidPaint(0.9, 0.9, 0.2)];
          v.strokeWeight = 3;
          v.strokeCap = 'NONE';
          v.strokeJoin = 'ROUND';
        }
        parent.appendChild(v);
        return v;
      }
      if (kindIdx === 5) {
        // Polygon / Star
        const p = host.api.createRectangle();
        const isStar = rand() < 0.5;
        Object.assign(p, {
          type: isStar ? 'STAR' : 'POLYGON',
          name: `${isStar ? 'Star' : 'Poly'}_${seed}_${idx}`,
          pointCount: isStar ? 5 : 6,
          ...(isStar && { innerRadius: 0.45 }),
          width: 90, height: 90, x, y, cornerRadius: rand() < 0.5 ? 6 : 0, cornerSmoothing: 0,
          fills: [solidPaint(0.7, 0.2, 0.8)], strokes: [],
        });
        parent.appendChild(p);
        return p;
      }
      if (kindIdx === 6) {
        // Boolean operation with fillGeometry
        const b = host.api.createRectangle();
        Object.assign(b, {
          type: 'BOOLEAN_OPERATION',
          name: `Bool_${seed}_${idx}`,
          booleanOperation: 'UNION',
          width: 100, height: 70, x, y,
          fills: [solidPaint(0.1, 0.8, 0.6)], strokes: [],
          fillGeometry: [{ windingRule: 'NONZERO', data: 'M 0 0 L 100 0 L 100 70 L 0 70 Z' }],
        });
        parent.appendChild(b);
        return b;
      }
      if (kindIdx === 7) {
        // Line
        const l = host.api.createLine();
        l.name = `Line_${seed}_${idx}`;
        l.resize(120, 0);
        l.relativeTransform = rigidMatrix(deg, x, y, false);
        l.strokes = [solidPaint(1, 1, 1)];
        l.strokeWeight = 3;
        parent.appendChild(l);
        return l;
      }
      if (kindIdx === 8) {
        // Text with styled runs / list / optional clip frame
        const t = host.api.createText();
        t.name = `Text_${seed}_${idx}`;
        t.fontName = { family: 'Inter', style: 'Regular' };
        t.fontSize = 16;
        t.characters = 'Alpha Beta\nGamma';
        t.textAutoResize = 'NONE';
        t.resize(150, 50);
        t.fills = [solidPaint(1, 1, 1)];
        t.setRangeFontName(0, 5, { family: 'Inter', style: 'Bold' });
        if (rand() < 0.4) {
          t.setRangeListOptions(0, 10, { type: 'UNORDERED' });
        }
        if (rand() < 0.35) {
          const clip = host.api.createFrame();
          clip.name = `ClipText_${seed}_${idx}`;
          clip.resize(150, 50);
          clip.x = x;
          clip.y = y;
          clip.clipsContent = true;
          clip.setPluginData(CLIP_TEXT_BOX, '1');
          t.x = 0;
          t.y = 0;
          clip.appendChild(t);
          parent.appendChild(clip);
          return clip;
        }
        t.x = x;
        t.y = y;
        parent.appendChild(t);
        return t;
      }
      if (kindIdx === 9) {
        // Sharp OUTSIDE stroke: MITER (native) vs ROUND/BEVEL (fallback)
        const r = host.api.createRectangle();
        r.name = `OutsideStroke_${seed}_${idx}`;
        r.resize(100, 70);
        r.x = x;
        r.y = y;
        r.cornerRadius = 0;
        r.fills = [solidPaint(0.2, 0.3, 0.7)];
        r.strokes = [solidPaint(1, 0.8, 0)];
        r.strokeWeight = 6;
        r.strokeAlign = 'OUTSIDE';
        if (allowFallback && rand() < 0.5) {
          r.strokeJoin = rand() < 0.5 ? 'ROUND' : 'BEVEL';
          wireFallback(r);
        } else {
          r.strokeJoin = 'MITER';
        }
        parent.appendChild(r);
        return r;
      }
      if (kindIdx === 10) {
        // Translucent GROUP: disjoint (native pushdown) OR overlapping / fill+CENTER stroke (fallback)
        const overlap = allowFallback && rand() < 0.6;
        const a = host.api.createRectangle();
        a.name = `GA_${seed}_${idx}`;
        a.resize(60, 60);
        a.x = x;
        a.y = y;
        a.fills = [solidPaint(0.9, 0.2, 0.2)];
        const b = host.api.createRectangle();
        b.name = `GB_${seed}_${idx}`;
        b.resize(60, 60);
        b.x = overlap ? x + 20 : x + 80;
        b.y = y;
        b.fills = [solidPaint(0.2, 0.2, 0.9)];
        if (overlap && allowHidden) {
          b.visible = false;
          expectHiddenBlocker = true;
        }
        parent.appendChild(a);
        parent.appendChild(b);
        const g = host.api.group([a, b], parent);
        g.name = `FadedGrp_${seed}_${idx}`;
        g.opacity = 0.5;
        if (overlap) wireFallback(g);
        return g;
      }
      if (kindIdx === 11) {
        // Mixed-corner rect (native vector)
        const r = host.api.createRectangle();
        r.name = `MixedRect_${seed}_${idx}`;
        r.resize(110, 70);
        r.x = x;
        r.y = y;
        (r as { cornerRadius: number | symbol }).cornerRadius = host.api.mixed;
        Object.assign(r, { topLeftRadius: 16, topRightRadius: 0, bottomRightRadius: 12, bottomLeftRadius: 4 });
        r.fills = [solidPaint(0.4, 0.8, 0.3)];
        parent.appendChild(r);
        return r;
      }
      if (kindIdx === 12) {
        // COMPONENT / INSTANCE container
        const c = host.api.createFrame();
        Object.assign(c, { type: rand() < 0.5 ? 'COMPONENT' : 'INSTANCE' });
        c.name = `Comp_${seed}_${idx}`;
        c.resize(100, 80);
        c.x = x;
        c.y = y;
        c.clipsContent = false;
        c.fills = [solidPaint(0.25, 0.25, 0.35)];
        const inner = host.api.createRectangle();
        inner.name = `CompInner_${seed}_${idx}`;
        inner.resize(60, 40);
        inner.x = 20;
        inner.y = 20;
        inner.fills = [solidPaint(0.9, 0.7, 0.1)];
        c.appendChild(inner);
        parent.appendChild(c);
        return c;
      }
      // kindIdx === 13: top-level hidden rect (always native) or empty translucent frame (native)
      if (rand() < 0.5) {
        const f = host.api.createFrame();
        f.name = `EmptyFadedFrame_${seed}_${idx}`;
        f.resize(80, 60);
        f.x = x;
        f.y = y;
        f.opacity = 0.6;
        f.fills = [solidPaint(0.6, 0.3, 0.8)];
        parent.appendChild(f);
        return f;
      }
      const h = host.api.createRectangle();
      h.name = `HiddenNative_${seed}_${idx}`;
      h.resize(50, 50);
      h.x = x;
      h.y = y;
      h.visible = false;
      h.fills = [solidPaint(0.5, 0.5, 0.5)];
      parent.appendChild(h);
      return h;
    };

    // Choose selection topology deterministically across 64 seeds
    const topology = seed % 5; // 0: single, 1: sibling pair, 2: nested [outer, inner], 3: nested fadedGroup->inner, 4: single with heavy fallback
    const series = seed % 2 === 0;
    const allowHiddenInFallback = seed === 19 || seed === 43;
    const selection: FrameNode[] = [];

    const rootA = host.api.createFrame();
    rootA.name = `FrameA_${seed}`;
    rootA.resize(1200, 1000);
    rootA.fills = [solidPaint(0.08, 0.08, 0.12)];
    selection.push(rootA);

    const layerCount = 5 + (seed % 6);
    for (let i = 0; i < layerCount; i++) {
      addDiverseLayer(rootA, i, true, false);
    }
    if (allowHiddenInFallback) {
      const ha = host.api.createRectangle();
      ha.name = `HidVisA_${seed}`;
      ha.resize(80, 80); ha.x = 50; ha.y = 50;
      ha.fills = [solidPaint(1, 0, 0)];
      const hb = host.api.createRectangle();
      hb.name = `HidVisB_${seed}`;
      hb.resize(80, 80); hb.x = 70; hb.y = 70;
      hb.fills = [solidPaint(0, 1, 0)];
      const hc = host.api.createRectangle();
      hc.name = `HidSecret_${seed}`;
      hc.resize(40, 40); hc.x = 60; hc.y = 60;
      hc.visible = false;
      hc.fills = [solidPaint(0, 0, 1)];
      rootA.appendChild(ha);
      rootA.appendChild(hb);
      rootA.appendChild(hc);
      const hg = host.api.group([ha, hb, hc], rootA);
      hg.name = `FadedHiddenGrp_${seed}`;
      hg.opacity = 0.5;
      hg.exportAsync = async () => {
        exportCalls.set(hg.id, (exportCalls.get(hg.id) ?? 0) + 1);
        return fbPngPool[0];
      };
      trackedFallbackNodes.add(hg);
      expectHiddenBlocker = true;
    }

    if (topology === 1) {
      const rootB = host.api.createFrame();
      rootB.name = `FrameB_${seed}`;
      rootB.resize(1000, 900);
      rootB.x = 1300;
      rootB.fills = [solidPaint(0.1, 0.1, 0.14)];
      for (let i = 0; i < 4; i++) addDiverseLayer(rootB, i + 20, true, false);
      selection.push(rootB);
    } else if (topology === 2) {
      const inner = host.api.createFrame();
      inner.name = `NestedInner_${seed}`;
      inner.resize(600, 500);
      inner.x = 120;
      inner.y = 120;
      inner.fills = [solidPaint(0.14, 0.14, 0.2)];
      rootA.appendChild(inner);
      const ang = host.api.createRectangle();
      ang.name = `NestedAngular_${seed}`;
      ang.resize(110, 90);
      ang.x = 40;
      ang.y = 40;
      ang.fills = [angularPaint()];
      ang.exportAsync = async () => {
        exportCalls.set(ang.id, (exportCalls.get(ang.id) ?? 0) + 1);
        return fbPngPool[seed % fbPngPool.length];
      };
      trackedFallbackNodes.add(ang);
      inner.appendChild(ang);
      addDiverseLayer(inner, 30, false, false);
      selection.push(inner);
    } else if (topology === 3) {
      const sibling = host.api.createRectangle();
      sibling.name = `FadedSib_${seed}`;
      sibling.resize(200, 200);
      sibling.x = 60;
      sibling.y = 60;
      sibling.fills = [solidPaint(0.8, 0.2, 0.2)];
      rootA.appendChild(sibling);
      const inner = host.api.createFrame();
      inner.name = `DeepInner_${seed}`;
      inner.resize(400, 350);
      inner.x = 100;
      inner.y = 100;
      inner.fills = [solidPaint(0.12, 0.18, 0.24)];
      rootA.appendChild(inner);
      const ang = host.api.createRectangle();
      ang.name = `DeepAngular_${seed}`;
      ang.resize(100, 80);
      ang.x = 30;
      ang.y = 30;
      ang.fills = [angularPaint()];
      ang.exportAsync = async () => {
        exportCalls.set(ang.id, (exportCalls.get(ang.id) ?? 0) + 1);
        return fbPngPool[(seed + 1) % fbPngPool.length];
      };
      trackedFallbackNodes.add(ang);
      inner.appendChild(ang);
      const fg = host.api.group([sibling, inner], rootA);
      fg.name = `OuterFaded_${seed}`;
      fg.opacity = 0.5;
      fg.exportAsync = async () => {
        exportCalls.set(fg.id, (exportCalls.get(fg.id) ?? 0) + 1);
        return fbPngPool[(seed + 2) % fbPngPool.length];
      };
      trackedFallbackNodes.add(fg);
      selection.push(inner);
    } else if (topology === 4) {
      // Ensure at least one fallback + multi-GIF dedup
      for (let gi = 0; gi < 4; gi++) {
        const gRect = host.api.createRectangle();
        gRect.name = `DedupGif_${seed}_${gi}`;
        gRect.resize(64, 48);
        gRect.x = 10 + gi * 70;
        gRect.y = 850;
        gRect.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: imgHashGifs[gi] }];
        rootA.appendChild(gRect);
      }
      const ang = host.api.createRectangle();
      ang.name = `GuaranteedFb_${seed}`;
      ang.resize(100, 80);
      ang.x = 400;
      ang.y = 850;
      ang.fills = [angularPaint()];
      ang.exportAsync = async () => {
        exportCalls.set(ang.id, (exportCalls.get(ang.id) ?? 0) + 1);
        return fbPngPool[seed % fbPngPool.length];
      };
      trackedFallbackNodes.add(ang);
      rootA.appendChild(ang);
    }

    const createsBefore = host.stats.creates;
    const snapshotBefore = deepSceneFingerprint(selection);

    // Step A: Initial export (rasterFallback: 'off')
    let result: Awaited<ReturnType<typeof exportPackage>> | undefined;
    let offer: ExportBlocked | undefined;
    try {
      result = await exportPackage(host.api, selection, signal, undefined, { series, normalizeRaster, rasterFallback: 'off' });
    } catch (err) {
      assert.ok(err instanceof ExportBlocked, `seed ${seed}: unexpected error ${String(err)}`);
      offer = err;
    }

    // Invariant: zero mutation in offer/native pass
    assert.equal(host.stats.creates, createsBefore, `seed ${seed}: offer mutated creates`);
    assert.equal(host.stats.commits, 0, `seed ${seed}: offer committed undo`);
    assert.equal(host.stats.removes.length, 0, `seed ${seed}: offer removed nodes`);
    assert.equal(deepSceneFingerprint(selection), snapshotBefore, `seed ${seed}: offer mutated scene`);
    assert.equal(exportCalls.size, 0, `seed ${seed}: offer must never invoke exportAsync`);

    if (expectHiddenBlocker) {
      assert.ok(offer && offer.hasHardBlockers, `seed ${seed}: hidden child in fallback group must hard-block`);
      assert.ok(offer.diagnostics.some(d => d.code === 'export.hidden-layer'), `seed ${seed}: expected export.hidden-layer`);
      totalHiddenBlocked++;
      continue;
    }

    let expectedFallbackCandidateCount = 0;
    let expectedCandidateIdsBySlide: Set<string>[] = [];

    if (offer) {
      assert.equal(offer.hasHardBlockers, false, `seed ${seed}: unexpected hard blocker ${offer.diagnostics.map(d => d.code)}`);
      assert.ok(offer.consentToken, `seed ${seed}: missing consentToken`);
      totalFallbackSeeds++;
      expectedFallbackCandidateCount = offer.fallbackCandidates.length;

      // Map candidate nodeIds per frame index (from candidate path '/frames/<idx>/...')
      expectedCandidateIdsBySlide = selection.map(() => new Set<string>());
      for (const c of offer.fallbackCandidates) {
        const m = /^\/frames\/(\d+)\//.exec(c.path);
        if (m) expectedCandidateIdsBySlide[Number(m[1])]?.add(c.nodeId);
      }

      // Deterministic stale-consent & ABA checks on selected seeds
      if (seed % 17 === 0) {
        // Mutate a native property after offer -> stale consent MUST reject with 0 exportAsync calls
        const origW = rootA.width;
        rootA.resize(origW + 10, rootA.height);
        await assert.rejects(
          exportPackage(host.api, selection, signal, undefined, {
            series, normalizeRaster, rasterFallback: { approvedFingerprint: offer.consentToken },
          }),
          (err: unknown) => err instanceof ExportBlocked && !err.hasHardBlockers && err.consentToken !== offer!.consentToken,
        );
        assert.equal(exportCalls.size, 0, `seed ${seed}: stale consent must not call exportAsync`);
        rootA.resize(origW, rootA.height);
        totalStaleConsentCaught++;
      }

      if (seed % 11 === 0 || seed % 13 === 0) {
        // ABA mutation via event during first fallback's exportAsync
        const firstCandId = offer.fallbackCandidates[0].nodeId;
        const targetNode = [...trackedFallbackNodes].find(n => n.id === firstCandId);
        if (targetNode) {
          const origExport = targetNode.exportAsync;
          let injected = false;
          targetNode.exportAsync = async opts => {
            const bytes = await origExport(opts);
            if (!injected) {
              injected = true;
              if (seed % 11 === 0) host.emitNodeChange([{ type: 'PROPERTY_CHANGE', id: targetNode.id }]);
              else host.emitStyleChange([{ type: 'PROPERTY_CHANGE', id: 'S:gen' }]);
            }
            return bytes;
          };
          await assert.rejects(
            exportPackage(host.api, selection, signal, undefined, {
              series, normalizeRaster, rasterFallback: { approvedFingerprint: offer.consentToken },
            }),
            (err: unknown) => err instanceof ExportBlocked && err.hasHardBlockers && err.diagnostics.some(d => d.code === 'export.stale-state'),
          );
          targetNode.exportAsync = origExport;
          exportCalls.clear();
          totalAbaCaught++;
        }
      }

      // Step B: Confirmed export with exact approvedFingerprint
      result = await exportPackage(host.api, selection, signal, undefined, {
        series, normalizeRaster, rasterFallback: { approvedFingerprint: offer.consentToken },
      });
    }

    assert.ok(result, `seed ${seed}: expected export result`);
    totalExportedSeeds++;

    // Invariant 1: Zero mutation of original Figma scene
    assert.equal(host.stats.creates, createsBefore, `seed ${seed}: export mutated creates`);
    assert.equal(host.stats.commits, 0, `seed ${seed}: export committed undo`);
    assert.equal(host.stats.removes.length, 0, `seed ${seed}: export removed nodes`);
    assert.equal(deepSceneFingerprint(selection), snapshotBefore, `seed ${seed}: export mutated scene`);

    // Invariant 2: Each unique fallback scene was rasterized at most once
    for (const [id, calls] of exportCalls) {
      assert.equal(calls, 1, `seed ${seed}: fallback node ${id} called exportAsync ${calls} times (expected 1)`);
    }

    // Decode and verify strict packet invariants
    const decoded = decodeExchange(result.bytes);
    const packet = decoded.value;
    const slides = series ? packet.documents[0].slides : packet.documents.map(d => d.slides[0]);
    assert.equal(slides.length, selection.length, `seed ${seed}: slide count mismatch`);

    const assetIds = new Set(packet.assets.map(a => a.id));
    const usedAssetIds = new Set<string>();

    // Invariant 3 & 4: Zero unresolved placeholders, valid asset refs, valid rigid matrices
    slides.forEach((slide, slideIdx) => {
      const seenFallbackIds = new Set<string>();
      const checkNodes = (list: typeof slide.nodes) => {
        for (const n of list) {
          if (n.kind === 'group') {
            checkNodes(n.children);
            continue;
          }
          const lineW = n.w;
          const lineH = n.kind === 'line' ? 1 : n.h;
          projectExchangeAffine(n.transform, lineW, lineH, `/seed/${seed}/slide/${slideIdx}/${n.id}`);
          if (n.image) {
            assert.ok(assetIds.has(n.image.id), `seed ${seed}: dangling image.id ${n.image.id}`);
            usedAssetIds.add(n.image.id);
          }
          if (expectedCandidateIdsBySlide[slideIdx]?.has(n.id)) {
            assert.ok(n.image, `seed ${seed} slide ${slideIdx}: candidate ${n.name} (${n.id}) left as unresolved placeholder without image`);
            seenFallbackIds.add(n.id);
          }
        }
      };
      checkNodes(slide.nodes);
      for (const expectedId of expectedCandidateIdsBySlide[slideIdx] ?? []) {
        assert.ok(seenFallbackIds.has(expectedId), `seed ${seed} slide ${slideIdx}: missing replaced fallback ${expectedId}`);
      }
    });

    assert.equal(usedAssetIds.size, assetIds.size, `seed ${seed}: packet contains unused assets`);
    if (expectedFallbackCandidateCount > 0 && result.diagnostics.length < 128) {
      assert.equal(
        result.diagnostics.filter(d => d.code === 'export.raster-fallback').length,
        expectedFallbackCandidateCount,
        `seed ${seed}: export.raster-fallback count mismatch`,
      );
    }

    // Invariant 5: Full editor import + staging + reverse export + import back into fresh Figma mock host
    const importPlan = await planKartochnayaImport(result.bytes, { validatePixels: decodeRaster });
    let idSeq = 0;
    const stagedDocs = await stageKartochnayaDocuments(importPlan, {
      projectId: `p-${seed}`,
      generateId: () => `gen-${seed}-${++idSeq}`,
      faces: facesMap,
    });
    assert.equal(stagedDocs.length, packet.documents.length);

    for (const doc of stagedDocs) {
      const back = await encodeKartochnayaSnapshotWithImages(doc, {
        createdAt: '2026-12-26T00:00:00.000Z',
        validatePixels: decodeRaster,
        allSlides: Boolean(doc.slides && doc.slides.length > 1),
        resolveFontFace: ({ weight }: { weight: string }) => Number(weight) >= 700 ? 'Bold' : 'Regular',
      });
      assert.equal(back.ok, true, `seed ${seed} doc ${doc.title}: reverse export failed: ${JSON.stringify(back.diagnostics)}`);
      const freshHost = makeHost(fbPngPool[0]);
      const figmaPlan = await planImport(freshHost.api, back.bytes, signal, () => {});
      const fontCheck = await figmaPlan.fonts.check([], signal);
      assert.deepEqual(fontCheck.missing, [], `seed ${seed}: unexpected missing fonts`);
      const applied = applyImport(freshHost.api, figmaPlan, '', () => true, []);
      assert.ok(!applied.failed, `seed ${seed} doc ${doc.title}: applyImport failed: ${JSON.stringify(applied.diagnostics)}`);
      assert.equal(applied.count, doc.slides ? doc.slides.length : 1);
      totalRoundTrippedDocs++;
    }
  }

  console.log(
    `[C8.2-R3 Generative 64-seed] exported=${totalExportedSeeds}, fallbackSeeds=${totalFallbackSeeds}, ` +
    `hiddenBlocked=${totalHiddenBlocked}, abaCaught=${totalAbaCaught}, staleConsentCaught=${totalStaleConsentCaught}, ` +
    `roundTrippedDocs=${totalRoundTrippedDocs}`,
  );
  assert.equal(totalExportedSeeds + totalHiddenBlocked, 64);
  assert.ok(totalFallbackSeeds >= 30);
  assert.ok(totalAbaCaught >= 4);
  assert.ok(totalStaleConsentCaught >= 2);
  assert.ok(totalHiddenBlocked === 2);
  assert.ok(totalRoundTrippedDocs >= 60);
});

// ---------------------------------------------------------------------------
// 2. Performance & Scale Benchmarks
// ---------------------------------------------------------------------------

test('C8.2-R3 Benchmark 1: 1200 native layers + 64 fallback candidates + normalized GIF/WebP/PNG completes under 5000ms', async () => {
  const normPng = makePng(512, 342, 77);
  const smallPng = makePng(32, 32, 88);
  const webpBytes = new Uint8Array(await readFile(photoPath('opaque.webp')));
  const gifBytes = makeStaticGif(512, 342, 'bench-gif');
  const fbPng = makePng(80, 60, 99);

  const host = makeHost(fbPng);
  const frame = host.api.createFrame();
  frame.name = 'ScaleBench1264';
  frame.resize(2000, 2000);
  frame.fills = [solidPaint(0.08, 0.08, 0.12)];

  const hPng = host.api.createImage(smallPng).hash;
  const hWebp = host.api.createImage(webpBytes).hash;
  const hGif = host.api.createImage(gifBytes).hash;

  for (let i = 0; i < 1200; i++) {
    const r = host.api.createRectangle();
    r.name = `Native_${i}`;
    r.resize(20, 20);
    r.x = (i % 40) * 25;
    r.y = Math.floor(i / 40) * 25;
    if (i % 30 === 0) r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hGif }];
    else if (i % 30 === 1) r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hWebp }];
    else if (i % 30 === 2) r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hPng }];
    else r.fills = [solidPaint((i % 10) / 10, 0.4, 0.7)];
    frame.appendChild(r);
  }

  let exportAsyncCalls = 0;
  for (let i = 0; i < 64; i++) {
    const r = host.api.createRectangle();
    r.name = `Fallback_${i}`;
    r.resize(80, 60);
    r.x = (i % 8) * 90;
    r.y = 1100 + Math.floor(i / 8) * 70;
    r.fills = [angularPaint()];
    r.exportAsync = async () => {
      exportAsyncCalls++;
      return fbPng;
    };
    frame.appendChild(r);
  }

  const normalizeRaster = async () => normPng;
  let consentToken: string | undefined;
  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { normalizeRaster, rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked && !err.hasHardBlockers && err.consentToken);
      consentToken = err.consentToken;
      return true;
    },
  );
  assert.equal(exportAsyncCalls, 0);

  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  const res = await exportPackage(host.api, [frame], signal, undefined, {
    normalizeRaster,
    rasterFallback: { approvedFingerprint: consentToken! },
  });
  const wallMs = Math.round(performance.now() - t0);
  const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

  console.log(
    `[C8.2-R3 Bench 1200+64] readMs=${res.readMs} rasterMs=${res.rasterMs} encodeMs=${res.encodeMs} ` +
    `readbackMs=${res.readbackMs} wallMs=${wallMs} heapDeltaMB=${heapDeltaMb.toFixed(2)}`,
  );

  assert.equal(exportAsyncCalls, 64, 'each unique fallback candidate must call exportAsync exactly once');
  const decoded = decodeExchange(res.bytes).value;
  const nodes = decoded.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 1264);
  for (let i = 1200; i < 1264; i++) {
    assert.ok(nodes[i].kind === 'rect' && nodes[i].image, `fallback node ${i} must have image`);
  }
  assert.equal(decoded.assets.length, 3, 'smallPng + deduplicated 512x342 normPng + fbPng = 3 assets');
  assert.ok(wallMs < 5000, `expected wallMs < 5000, got ${wallMs}ms`);
});

test('C8.2-R3 Benchmark 2: nested [outerFrame, innerFrame] with 600 native + 20 fallbacks reuses exportAsync and completes under 5000ms', async () => {
  const fbPng = makePng(60, 40, 123);
  const host = makeHost(fbPng);
  const outer = host.api.createFrame();
  outer.name = 'NestedBenchOuter';
  outer.resize(2000, 2000);
  outer.fills = [solidPaint(0.1, 0.1, 0.14)];

  const inner = host.api.createFrame();
  inner.name = 'NestedBenchInner';
  inner.resize(1500, 1500);
  inner.x = 200;
  inner.y = 200;
  inner.fills = [];
  outer.appendChild(inner);

  for (let i = 0; i < 600; i++) {
    const r = host.api.createRectangle();
    r.name = `InnerNative_${i}`;
    r.resize(15, 15);
    r.x = (i % 30) * 20;
    r.y = Math.floor(i / 30) * 20;
    r.fills = [solidPaint(0.2, 0.5, 0.8)];
    inner.appendChild(r);
  }

  let exportAsyncCalls = 0;
  for (let i = 0; i < 20; i++) {
    const r = host.api.createRectangle();
    r.name = `InnerFb_${i}`;
    r.resize(60, 40);
    r.x = (i % 5) * 70;
    r.y = 700 + Math.floor(i / 5) * 50;
    r.fills = [angularPaint()];
    r.exportAsync = async () => {
      exportAsyncCalls++;
      return fbPng;
    };
    inner.appendChild(r);
  }

  let consentToken: string | undefined;
  await assert.rejects(
    exportPackage(host.api, [outer, inner], signal, undefined, { series: false, rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked && !err.hasHardBlockers && err.consentToken);
      consentToken = err.consentToken;
      return true;
    },
  );
  assert.equal(exportAsyncCalls, 0);

  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  const res = await exportPackage(host.api, [outer, inner], signal, undefined, {
    series: false,
    rasterFallback: { approvedFingerprint: consentToken! },
  });
  const wallMs = Math.round(performance.now() - t0);
  const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

  console.log(
    `[C8.2-R3 Bench Nested 600+20] readMs=${res.readMs} rasterMs=${res.rasterMs} encodeMs=${res.encodeMs} ` +
    `readbackMs=${res.readbackMs} wallMs=${wallMs} heapDeltaMB=${heapDeltaMb.toFixed(2)}`,
  );

  assert.equal(exportAsyncCalls, 20, '20 unique fallback scenes must be rasterized only ONCE across both nested cards');
  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.documents.length, 2);
  const card0Group = decoded.documents[0].slides[0].nodes[0];
  assert.equal(card0Group.kind, 'group');
  const card1Nodes = decoded.documents[1].slides[0].nodes;
  assert.equal(card0Group.children.length, 620);
  assert.equal(card1Nodes.length, 620);
  for (let i = 600; i < 620; i++) {
    assert.ok(card0Group.children[i].kind === 'rect' && card0Group.children[i].image, `card 0 fallback ${i} must have image`);
    assert.ok(card1Nodes[i].kind === 'rect' && card1Nodes[i].image, `card 1 fallback ${i} must have image`);
  }
  assert.equal(res.diagnostics.filter(d => d.code === 'export.raster-fallback').length, 40);
  assert.ok(wallMs < 5000, `expected wallMs < 5000, got ${wallMs}ms`);
});
