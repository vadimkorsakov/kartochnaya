import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { decodeExchange, EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
import { inspectImage } from '../../../src/exchange/images.mjs';
import { exportPackage, ExportBlocked } from '../src/export.ts';
import { mockHost } from './host.mjs';

const signal = { aborted: false };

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

const skewedCropPaint = (imageHash: string): ImagePaint => ({
  type: 'IMAGE',
  scaleMode: 'CROP',
  imageHash,
  imageTransform: [[1, 0.35, 0], [0, 1, 0]],
});

function makePng(width: number, height: number, seed = 1): Uint8Array {
  const png = new PNG({ width, height });
  png.data[0] = seed & 255;
  png.data[1] = (seed >> 8) & 255;
  png.data[2] = (seed >> 16) & 255;
  png.data[3] = 255;
  return new Uint8Array(PNG.sync.write(png, { deflateLevel: 1 }));
}

function inspectDimensions(bytes: Uint8Array): { width: number; height: number } {
  try {
    const info = inspectImage(bytes, EXCHANGE_LIMITS, '/dim');
    if (!info) return { width: 16, height: 16 };
    return (info.orientation ?? 1) >= 5 ? { width: info.height, height: info.width } : { width: info.width, height: info.height };
  } catch {
    return { width: 16, height: 16 };
  }
}

function makeHost(fallbackPng?: Uint8Array) {
  const defaultPng = fallbackPng ?? makePng(200, 200, 1);
  return mockHost({
    imageBytes: defaultPng,
    imageDimensions: inspectDimensions,
    fontNames: [
      { family: 'Inter', style: 'Regular' },
      { family: 'Inter', style: 'Bold' },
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

function makeRect(
  host: ReturnType<typeof makeHost>,
  parent: FrameNode | GroupNode,
  name: string,
  w: number,
  h: number,
  x = 0,
  y = 0,
) {
  const node = host.api.createRectangle();
  node.name = name;
  node.resize(w, h);
  node.x = x;
  node.y = y;
  parent.appendChild(node);
  return node;
}

function findAssetDims(decoded: ReturnType<typeof decodeExchange>['value'], assetId: string) {
  const asset = decoded.assets.find(a => a.id === assetId);
  assert.ok(asset, `asset ${assetId} must exist in decoded package`);
  return { width: asset.width, height: asset.height, mime: asset.mime };
}

// ---------------------------------------------------------------------------
// 1. Five large IMAGE (4096x2048) + GRADIENT_ANGULAR (Phase 0 fallback)
// ---------------------------------------------------------------------------
test('R4-1: 5x 4096x2048 IMAGE + GRADIENT_ANGULAR offers 5 soft fallbacks and deduplicates to 1 asset', async () => {
  const fallbackPng = makePng(200, 200, 41);
  const host = makeHost(fallbackPng);
  const frame = makeFrame(host, 'Phase0Composite', 2000, 2000);
  let exportAsyncCalls = 0;

  for (let i = 0; i < 5; i++) {
    const bigPng = makePng(4096, 2048, 10 + i);
    const hash = host.api.createImage(bigPng).hash;
    const rect = makeRect(host, frame, `CompAngular_${i}`, 200, 200, i * 220, 0);
    rect.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }, angularPaint()];
    rect.exportAsync = async () => {
      exportAsyncCalls++;
      return fallbackPng;
    };
  }
  const nativeRect = makeRect(host, frame, 'NativeLabel', 300, 80, 0, 300);
  nativeRect.fills = [solidPaint(0.9, 0.2, 0.3)];

  let consentToken: string | undefined;
  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(
        err.hasHardBlockers,
        false,
        `expected soft fallback offer, got: ${err.diagnostics.map(d => `${d.code}:${d.detail ?? ''}`).join(', ')}`,
      );
      assert.equal(err.fallbackCandidates.length, 5, 'must propose exactly 5 fallback candidates');
      assert.ok(err.consentToken, 'offer must include consentToken');
      consentToken = err.consentToken;
      return true;
    },
  );
  assert.equal(exportAsyncCalls, 0, 'offer phase must not invoke exportAsync');

  const res = await exportPackage(host.api, [frame], signal, undefined, {
    rasterFallback: { approvedFingerprint: consentToken! },
  });
  assert.equal(exportAsyncCalls, 5, 'confirm phase must invoke exportAsync once per fallback');
  assert.equal(frame.children.length, 6, 'source frame must not be mutated');
  assert.equal((frame.children[0] as RectangleNode).fills.length, 2, 'source fills must remain intact');

  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.assets.length, 1, 'must contain only 1 deduplicated 200x200 fallback asset (no discarded 4096x2048 assets)');
  assert.equal(decoded.assets[0].width, 200);
  assert.equal(decoded.assets[0].height, 200);

  const nodes = decoded.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 6, 'slide must keep all 5 fallbacks + 1 native rect');
  for (let i = 0; i < 5; i++) {
    const n = nodes.find(node => node.name === `CompAngular_${i}`);
    assert.ok(n && n.kind === 'rect' && n.image, `CompAngular_${i} must have raster image`);
    assert.equal(n.image.id, decoded.assets[0].id);
  }
  const surviving = nodes.find(node => node.name === 'NativeLabel');
  assert.ok(surviving && surviving.kind === 'rect' && surviving.fill, 'NativeLabel must survive with solid fill');
});

// ---------------------------------------------------------------------------
// 2. Five large IMAGE (4096x2048) + incompatible CROP (Phase 2 fallback)
// ---------------------------------------------------------------------------
test('R4-2: 5x 4096x2048 IMAGE + skewed CROP offers 5 soft Phase 2 fallbacks with no discarded assets or duplicates', async () => {
  const fallbackPng = makePng(200, 200, 42);
  const host = makeHost(fallbackPng);
  const frame = makeFrame(host, 'Phase2Composite', 2000, 2000);
  let exportAsyncCalls = 0;

  for (let i = 0; i < 5; i++) {
    const bigPng = makePng(4096, 2048, 30 + i);
    const cropPng = makePng(16, 16, 60 + i);
    const bigHash = host.api.createImage(bigPng).hash;
    const cropHash = host.api.createImage(cropPng).hash;
    const rect = makeRect(host, frame, `CompCrop_${i}`, 200, 200, i * 220, 0);
    rect.fills = [
      { type: 'IMAGE', scaleMode: 'FILL', imageHash: bigHash },
      skewedCropPaint(cropHash),
    ];
    rect.exportAsync = async () => {
      exportAsyncCalls++;
      return fallbackPng;
    };
  }
  const nativeRect = makeRect(host, frame, 'NativeBadge', 160, 80, 0, 300);
  nativeRect.fills = [solidPaint(0.1, 0.7, 0.4)];

  let consentToken: string | undefined;
  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(
        err.hasHardBlockers,
        false,
        `expected soft fallback offer, got: ${err.diagnostics.map(d => `${d.code}:${d.detail ?? ''}`).join(', ')}`,
      );
      assert.equal(err.fallbackCandidates.length, 5, 'must propose exactly 5 fallback candidates');
      assert.ok(err.consentToken);
      consentToken = err.consentToken;
      return true;
    },
  );
  assert.equal(exportAsyncCalls, 0, 'offer phase must not invoke exportAsync');

  const res = await exportPackage(host.api, [frame], signal, undefined, {
    rasterFallback: { approvedFingerprint: consentToken! },
  });
  assert.equal(exportAsyncCalls, 5, 'confirm phase must invoke exportAsync once per composite rect');

  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.assets.length, 1, 'must contain only 1 deduplicated 200x200 fallback asset (no discarded 4096x2048 or 16x16 assets)');
  assert.equal(decoded.assets[0].width, 200);
  assert.equal(decoded.assets[0].height, 200);

  const nodes = decoded.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 6, 'must not duplicate native sublayers when replacing composite slot');
  for (let i = 0; i < 5; i++) {
    const n = nodes.find(node => node.name === `CompCrop_${i}`);
    assert.ok(n && n.kind === 'rect' && n.image, `CompCrop_${i} must be replaced with single raster rect`);
    assert.equal(n.image.id, decoded.assets[0].id);
  }
  const surviving = nodes.find(node => node.name === 'NativeBadge');
  assert.ok(surviving && surviving.kind === 'rect' && surviving.fill, 'NativeBadge must survive with solid fill');
});

// ---------------------------------------------------------------------------
// 3. False assets count overflow (>128 unique input hashes, <=128 surviving)
// ---------------------------------------------------------------------------
test('R4-3: 100 native unique assets + 35 composite fallbacks (>128 input hashes) succeeds with 101 unique assets', async () => {
  const fallbackPng = makePng(200, 200, 43);
  const host = makeHost(fallbackPng);
  const frame = makeFrame(host, 'CountOverflow', 2000, 2000);
  let exportAsyncCalls = 0;

  for (let i = 0; i < 100; i++) {
    const png = makePng(16, 16, 100 + i);
    const hash = host.api.createImage(png).hash;
    const r = makeRect(host, frame, `NativeImg_${i}`, 16, 16, (i % 20) * 20, Math.floor(i / 20) * 20);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
  }

  for (let i = 0; i < 20; i++) {
    const png = makePng(16, 16, 300 + i);
    const hash = host.api.createImage(png).hash;
    const r = makeRect(host, frame, `AngDrop_${i}`, 200, 200, (i % 5) * 210, 200 + Math.floor(i / 5) * 210);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }, angularPaint()];
    r.exportAsync = async () => {
      exportAsyncCalls++;
      return fallbackPng;
    };
  }

  for (let i = 0; i < 15; i++) {
    const pngA = makePng(16, 16, 500 + i);
    const pngB = makePng(16, 16, 700 + i);
    const hashA = host.api.createImage(pngA).hash;
    const hashB = host.api.createImage(pngB).hash;
    const r = makeRect(host, frame, `CropDrop_${i}`, 200, 200, (i % 5) * 210, 1100 + Math.floor(i / 5) * 210);
    r.fills = [
      { type: 'IMAGE', scaleMode: 'FILL', imageHash: hashA },
      skewedCropPaint(hashB),
    ];
    r.exportAsync = async () => {
      exportAsyncCalls++;
      return fallbackPng;
    };
  }

  let consentToken: string | undefined;
  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(
        err.hasHardBlockers,
        false,
        `expected soft fallback offer, got: ${err.diagnostics.map(d => `${d.code}:${d.detail ?? ''}`).join(', ')}`,
      );
      assert.equal(err.fallbackCandidates.length, 35);
      assert.ok(err.consentToken);
      consentToken = err.consentToken;
      return true;
    },
  );
  assert.equal(exportAsyncCalls, 0);

  const res = await exportPackage(host.api, [frame], signal, undefined, {
    rasterFallback: { approvedFingerprint: consentToken! },
  });
  assert.equal(exportAsyncCalls, 35);

  const decoded = decodeExchange(res.bytes).value;
  assert.equal(decoded.assets.length, 101, '100 native PNGs + 1 shared 200x200 fallback PNG = 101 assets');
  const nodes = decoded.documents[0].slides[0].nodes;
  assert.equal(nodes.length, 135);
  const nativeIds = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const n = nodes.find(node => node.name === `NativeImg_${i}`);
    assert.ok(n && n.kind === 'rect' && n.image);
    const dims = findAssetDims(decoded, n.image.id);
    assert.equal(dims.width, 16);
    assert.equal(dims.height, 16);
    nativeIds.add(n.image.id);
  }
  assert.equal(nativeIds.size, 100, 'all 100 native image assets must remain distinct and intact');
});

// ---------------------------------------------------------------------------
// 4. Shared hash across discarded composite fallback and surviving native layer
// ---------------------------------------------------------------------------
test('R4-4: shared 4096x2048 hash in discarded fallback and surviving native layer preserves surviving image (single & nested frames)', async () => {
  const fallbackPng = makePng(200, 200, 44);
  const sharedBig = makePng(4096, 2048, 801);

  for (const nested of [false, true]) {
    const host = makeHost(fallbackPng);
    const sharedHash = host.api.createImage(sharedBig).hash;
    const outerFrame = makeFrame(host, 'OuterFrame', 2000, 2000);
    let innerFrame: FrameNode | undefined;

    let survivingParent: FrameNode = outerFrame;
    if (nested) {
      innerFrame = makeFrame(host, 'InnerFrame', 1200, 1200);
      innerFrame.x = 100;
      innerFrame.y = 100;
      outerFrame.appendChild(innerFrame);
      survivingParent = innerFrame;
    }

    const surviving = makeRect(host, survivingParent, 'SurvivingShared', 400, 200, 20, 20);
    surviving.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: sharedHash }];

    const angComp = makeRect(host, outerFrame, 'DropAngShared', 200, 200, 0, 1400);
    angComp.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: sharedHash }, angularPaint()];
    angComp.exportAsync = async () => fallbackPng;

    const cropComp = makeRect(host, outerFrame, 'DropCropShared', 200, 200, 250, 1400);
    cropComp.fills = [
      { type: 'IMAGE', scaleMode: 'FILL', imageHash: sharedHash },
      skewedCropPaint(sharedHash),
    ];
    cropComp.exportAsync = async () => fallbackPng;

    // 4 additional discarded 4096x2048 hashes (total with sharedHash = 5 > totalImagePixels if miscounted)
    for (let i = 0; i < 4; i++) {
      const extraHash = host.api.createImage(makePng(4096, 2048, 810 + i)).hash;
      const r = makeRect(host, outerFrame, `DropExtra_${i}`, 200, 200, 500 + i * 220, 1400);
      r.fills = [
        { type: 'IMAGE', scaleMode: 'FILL', imageHash: extraHash },
        i % 2 === 0 ? angularPaint() : skewedCropPaint(sharedHash),
      ];
      r.exportAsync = async () => fallbackPng;
    }

    const selection = nested ? [outerFrame, innerFrame!] : [outerFrame];
    let consentToken: string | undefined;
    await assert.rejects(
      exportPackage(host.api, selection, signal, undefined, { rasterFallback: 'off' }),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked);
        assert.equal(
          err.hasHardBlockers,
          false,
          `nested=${nested}: expected soft fallback offer, got: ${err.diagnostics.map(d => `${d.code}:${d.detail ?? ''}`).join(', ')}`,
        );
        assert.equal(err.fallbackCandidates.length, 6);
        assert.ok(err.consentToken);
        consentToken = err.consentToken;
        return true;
      },
    );

    const res = await exportPackage(host.api, selection, signal, undefined, {
      rasterFallback: { approvedFingerprint: consentToken! },
    });
    const decoded = decodeExchange(res.bytes).value;
    assert.equal(decoded.assets.length, 2, `nested=${nested}: must contain 1 shared 4096x2048 asset + 1 200x200 fallback asset`);

    const outerNodes = decoded.documents[0].slides[0].nodes;
    const checkSurviving = (list: typeof outerNodes, label: string) => {
      const n = list.find(node => node.name === 'SurvivingShared');
      assert.ok(n && n.kind === 'rect' && n.image, `${label}: SurvivingShared must keep image`);
      const dims = findAssetDims(decoded, n.image.id);
      assert.equal(dims.width, 4096, `${label}: SurvivingShared must keep 4096x2048 asset`);
      assert.equal(dims.height, 2048);
    };

    if (nested) {
      const innerGroup = outerNodes.find(n => n.name === 'InnerFrame');
      assert.ok(innerGroup && innerGroup.kind === 'group');
      checkSurviving(innerGroup.children, 'outer->inner');
      checkSurviving(decoded.documents[1].slides[0].nodes, 'standalone-inner');
    } else {
      checkSurviving(outerNodes, 'single-frame');
    }

    const fbNode = outerNodes.find(n => n.name === 'DropAngShared');
    assert.ok(fbNode && fbNode.kind === 'rect' && fbNode.image);
    assert.deepEqual(findAssetDims(decoded, fbNode.image.id), { width: 200, height: 200, mime: 'image/png' });
  }
});

// ---------------------------------------------------------------------------
// 5. Control: fully native composite fills exceeding totalImagePixels MUST fail
// ---------------------------------------------------------------------------
test('R4-5 (control): 5x fully native 4096x2048 IMAGE + SOLID exceeding totalImagePixels fails hard before exportAsync', async () => {
  const host = makeHost();
  const frame = makeFrame(host, 'NativeOverBudget', 2000, 2000);
  let exportAsyncCalls = 0;

  for (let i = 0; i < 5; i++) {
    const hash = host.api.createImage(makePng(4096, 2048, 900 + i)).hash;
    const rect = makeRect(host, frame, `NativeComp_${i}`, 200, 200, i * 220, 0);
    rect.fills = [
      { type: 'IMAGE', scaleMode: 'FILL', imageHash: hash },
      solidPaint(0.2, 0.3, 0.8, 0.5),
    ];
    rect.exportAsync = async () => {
      exportAsyncCalls++;
      return makePng(200, 200, 1);
    };
  }

  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      assert.equal(err.hasHardBlockers, true, 'must hard-block over-budget native assets');
      assert.equal(err.fallbackCandidates.length, 0);
      assert.ok(err.diagnostics.some(d => d.code === 'export.asset-budget'));
      return true;
    },
  );
  assert.equal(exportAsyncCalls, 0);
});

// ---------------------------------------------------------------------------
// 6. Control: corrupt or oversized input image inside fallback candidate
// ---------------------------------------------------------------------------
test('R4-6 (control): corrupt or oversized input image inside Phase 0 or Phase 2 fallback candidate hard-blocks before exportAsync', async () => {
  const corruptBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
  const validBig = makePng(4096, 2048, 950);
  const validSmall = makePng(16, 16, 951);

  const cases: { name: string; build: (host: ReturnType<typeof makeHost>, frame: FrameNode) => RectangleNode }[] = [
    {
      name: 'corrupt IMAGE + ANGULAR (Phase 0)',
      build: (host, frame) => {
        const hash = host.api.createImage(corruptBytes).hash;
        const img = host.api.getImageByHash(hash)!;
        img.getSizeAsync = async () => ({ width: 16, height: 16 });
        const r = makeRect(host, frame, 'CorruptAng', 200, 200);
        r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }, angularPaint()];
        return r;
      },
    },
    {
      name: 'oversized 5000x100 IMAGE + ANGULAR (Phase 0)',
      build: (host, frame) => {
        const hash = host.api.createImage(validSmall).hash;
        const img = host.api.getImageByHash(hash)!;
        img.getSizeAsync = async () => ({ width: 9000, height: 100 });
        const r = makeRect(host, frame, 'OversizedAng', 200, 200);
        r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }, angularPaint()];
        return r;
      },
    },
    {
      name: 'corrupt IMAGE + skewed CROP (Phase 2)',
      build: (host, frame) => {
        const badHash = host.api.createImage(corruptBytes).hash;
        const badImg = host.api.getImageByHash(badHash)!;
        badImg.getSizeAsync = async () => ({ width: 16, height: 16 });
        const cropHash = host.api.createImage(validSmall).hash;
        const r = makeRect(host, frame, 'CorruptCrop', 200, 200);
        r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: badHash }, skewedCropPaint(cropHash)];
        return r;
      },
    },
    {
      name: 'valid IMAGE + corrupt skewed CROP (Phase 2)',
      build: (host, frame) => {
        const okHash = host.api.createImage(validBig).hash;
        const badHash = host.api.createImage(corruptBytes).hash;
        const badImg = host.api.getImageByHash(badHash)!;
        badImg.getSizeAsync = async () => ({ width: 16, height: 16 });
        const r = makeRect(host, frame, 'ValidPlusCorruptCrop', 200, 200);
        r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: okHash }, skewedCropPaint(badHash)];
        return r;
      },
    },
  ];

  for (const c of cases) {
    const host = makeHost();
    const frame = makeFrame(host, 'BadInput', 2000, 2000);
    const rect = c.build(host, frame);
    let exportAsyncCalls = 0;
    rect.exportAsync = async () => {
      exportAsyncCalls++;
      return makePng(200, 200, 1);
    };
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'apply' }),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked, `${c.name}: expected ExportBlocked`);
        assert.equal(err.hasHardBlockers, true, `${c.name}: must hard-block`);
        return true;
      },
    );
    assert.equal(exportAsyncCalls, 0, `${c.name}: must not call exportAsync`);
  }
});

// ---------------------------------------------------------------------------
// 7. Control: final fallback PNGs exceeding totalImagePixels MUST fail cleanly
// ---------------------------------------------------------------------------
test('R4-7 (control): 5 distinct 4096x2048 fallback PNGs exceeding totalImagePixels fails with export.asset-budget', async () => {
  const host = makeHost();
  const frame = makeFrame(host, 'FallbackOverBudget', 5000, 5000);
  const smallPng = makePng(16, 16, 970);
  const smallHash = host.api.createImage(smallPng).hash;

  for (let i = 0; i < 5; i++) {
    const r = makeRect(host, frame, `HugeFb_${i}`, 4096, 2048, 0, i * 10);
    r.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: smallHash }, angularPaint()];
    const distinctBig = makePng(4096, 2048, 980 + i);
    r.exportAsync = async () => distinctBig;
  }

  let consentToken: string | undefined;
  await assert.rejects(
    exportPackage(host.api, [frame], signal, undefined, { rasterFallback: 'off' }),
    (err: unknown) => {
      assert.ok(err instanceof ExportBlocked);
      if (!err.hasHardBlockers && err.consentToken) {
        consentToken = err.consentToken;
      } else {
        assert.equal(err.hasHardBlockers, true);
        assert.ok(err.diagnostics.some(d => d.code === 'export.asset-budget'));
      }
      return true;
    },
  );

  if (consentToken) {
    await assert.rejects(
      exportPackage(host.api, [frame], signal, undefined, {
        rasterFallback: { approvedFingerprint: consentToken },
      }),
      (err: unknown) => {
        assert.ok(err instanceof ExportBlocked);
        assert.equal(err.hasHardBlockers, true);
        assert.ok(
          err.diagnostics.some(d => d.code === 'export.asset-budget'),
          `expected export.asset-budget, got ${err.diagnostics.map(d => d.code).join(', ')}`,
        );
        return true;
      },
    );
  }
});
