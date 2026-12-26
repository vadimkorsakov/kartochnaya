import { PNG } from 'pngjs';
import { exportPackage, ExportBlocked } from '../../integrations/figma/src/export.ts';
import { mockHost } from '../../integrations/figma/test/host.mjs';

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
