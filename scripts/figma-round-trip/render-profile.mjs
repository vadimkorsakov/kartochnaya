import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { cpus } from 'node:os';
import { chromium, firefox, devices } from 'playwright';
import { PNG } from 'pngjs';
import { posterLayers, posterDocument, mockFigmaPosterSeries, posterProject } from './render-fixtures.mjs';

const [bundle = 'dist/netlify/index.html', engine = 'firefox', resultDir = 'test-results/render-profile'] = process.argv.slice(2);
const variants = (process.env.PROFILE_VARIANTS || 'A,B,C,D').split(',');
const counts = (process.env.PROFILE_COUNTS || '1,5,10,20').split(',').map(Number);
const source = await readFile(bundle, 'utf8');
const mobile = engine === 'mobile';
const photoMode = process.env.PROFILE_PHOTOS || 'shared';
const browser = engine === 'firefox' ? await firefox.launch() : await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
});
const output = resolve(resultDir);
await mkdir(output, { recursive: true });

const probe = String.raw`
const totals = {};
let surfaces = 0, surfaceBytes = 0, decoded = 0, writes = 0, blurDraws = 0, serializedBytes = 0;
const longTasks = [];
if (PerformanceObserver.supportedEntryTypes.includes('longtask'))
  new PerformanceObserver(list => longTasks.push(...list.getEntries().map(entry => entry.duration))).observe({type:'longtask'});
const drawImage = CanvasRenderingContext2D.prototype.drawImage;
CanvasRenderingContext2D.prototype.drawImage = function(...args) {
  if (this.filter.startsWith('blur(')) blurDraws++;
  return drawImage.apply(this,args);
};
const stringify = JSON.stringify;
JSON.stringify = function(value, ...args) {
  const result = stringify.call(this,value,...args);
  if (value?.elements && value?.width && result) serializedBytes += result.length;
  return result;
};
const storePut = IDBObjectStore.prototype.put;
IDBObjectStore.prototype.put = function(...args) { if (this.name === 'docs') writes++; return storePut.apply(this,args); };
const timed = (key, fn) => function (...args) {
  const start = performance.now();
  try { return fn.apply(this, args); } finally {
    const row = totals[key] ||= { calls: 0, ms: 0 };
    row.calls++; row.ms += performance.now() - start;
  }
};
const makeCanvas = document.createElement;
document.createElement = function (tag, ...args) {
  const result = makeCanvas.call(this, tag, ...args);
  if (tag === 'canvas') {
    const createContext = result.getContext;
    result.getContext = function (...args) {
      this.getContext = createContext;
      surfaces++; surfaceBytes += this.width * this.height * 4;
      return createContext.apply(this, args);
    };
  }
  return result;
};
const startImage = window.Image;
window.Image = function (...args) { decoded++; return new startImage(...args); };
paintDocument = timed('document', paintDocument);
paintStack = timed('stack', paintStack);
paintElement = timed('element', paintElement);
fxBlurBuffer = timed('blur', fxBlurBuffer);
fxShadowBuffer = timed('shadow', fxShadowBuffer);
window.renderProfile = {
  reset() { for (const key of Object.keys(totals)) delete totals[key]; surfaces = surfaceBytes = decoded = writes = blurDraws = serializedBytes = 0; longTasks.length = 0; },
  async run(doc, steps) {
    openEditor();
    await loadBundledRoboto();
    const scene = () => {
      const out = document.createElement('canvas');
      out.width = doc.width; out.height = doc.height;
      pngRendering = true;
      try { paintDocument(out.getContext('2d'), slideAsDoc(doc, 0), false); } finally { pngRendering = false; }
      return out;
    };
    if (!steps) return scene().toDataURL();
    const next = () => new Promise(requestAnimationFrame);
    const snapshot = () => ({ totals: structuredClone(totals), surfaces, surfaceBytes, imageCreations: decoded, idbWrites: writes, blurDraws, serializedDocumentChars: serializedBytes,
      longTasks: PerformanceObserver.supportedEntryTypes.includes('longtask') ? [...longTasks] : null });
    const once = async (label, action) => {
      this.reset(); await next();
      const start = performance.now(); action(); const js = performance.now() - start;
      await next(); const toFrame = performance.now() - start;
      await next();
      return { label, js, toFrame, ...snapshot() };
    };
    const cold = await once('open', () => setDoc(doc));
    await Promise.all(doc.elements.filter(e => e.imageSrc).map(e => imageResource(e.imageSrc).completion));
    for (let i = 0; i < 4; i++) await next();
    const zoom = await once('zoom', () => setZoom(.28));
    const viewport = document.querySelector('#canvas').toDataURL();
    this.reset();
    const frames = [], inputToFrame = [];
    let last = await next();
    for (let i = 0; i < steps; i++) {
      const start = performance.now(); setZoom(.27 + ((i % 6) * .014));
      const time = await next();
      frames.push(time - last); inputToFrame.push(performance.now() - start); last = time;
    }
    await next();
    const warmNavigation = { frames, inputToFrame, ...snapshot() };
    const stage = document.querySelector('#stageScroller');
    const pan = await once('pan', () => { stage.scrollLeft += 150; stage.scrollTop += 30; });
    const title = app.doc.elements.find(e => e.type === 'text');
    const figure = app.doc.elements.find(e => e.fillType === 'gradient');
    const effect = app.doc.elements.find(e => e.effects?.length);
    const select = await once('select', () => setSelected([title.id]));
    const move = await once('move shape', () => { figure.x += 8; commit(); });
    const edit = await once('title edit', () => { title.text += '!'; commit(); });
    const moveEffect = effect && await once('move effect', () => { effect.x += 6; commit(); });
    const radius = effect && await once('effect radius', () => { effect.effects[0].radius += 7; commit(); });
    const opacity = effect && await once('effect opacity', () => { effect.opacity -= 7; commit(); });
    const undo = await once('undo', () => document.querySelector('#undoBtn').click());
    const redo = await once('redo', () => document.querySelector('#redoBtn').click());
    const png = await once('export render', () => scene().toDataURL());
    const switchBoard = app.doc.slides.length > 1 && await once('switch board', () => changeSlide(1, true));
    return { viewport, cold, zoom, warmNavigation, pan, select, move, edit, moveEffect, radius, opacity, undo, redo, png, switchBoard };
  }
};
`;
const marker = '\n  })();\n})();';
if (!source.includes(marker)) throw Error('Could not locate editor closure in built HTML');
const instrumented = source.replace(marker, '\n' + probe + marker);
async function freshPage() {
  const context = await browser.newContext({
    ...(mobile ? devices['Pixel 7'] : { viewport: { width: 1280, height: 900 } }),
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  await page.route('http://127.0.0.1:3913/**', route => route.fulfill({
    contentType: 'text/html', body: instrumented,
  }));
  page.on('pageerror', error => console.error(error));
  await page.goto('http://127.0.0.1:3913/');
  await page.waitForFunction(() => window.renderProfile && !document.querySelector('#createTemplateBtn').disabled, null, {timeout: 10000});
  return { page, context };
}
const results = [];
try {
    const { page: setup, context } = await freshPage();
  const baseImage = await setup.evaluate(d => window.renderProfile.run(d, 0), posterDocument('backdrop', posterLayers().back, 1));
  await context.close();
  for (const variant of variants) for (const count of counts) {
    try {
      const { back, foreground, rasterBackdrop } = posterLayers(baseImage);
      const elements = variant === 'A' ? [rasterBackdrop, ...foreground] : [...back, ...foreground];
      let doc = posterDocument(variant + '-' + count, elements, count, photoMode);
      if ('CD'.includes(variant)) {
        const fixture = await mockFigmaPosterSeries(doc, variant === 'C');
        for (const [index, bytes] of fixture.packages.entries()) {
          await writeFile(resolve(output, doc.id + '-' + (index + 1) + '.kartofx'), bytes);
        }
        doc = fixture.document;
      }
      if (count === 1 && variant !== 'A') await writeFile(resolve(output, variant + '.json'), JSON.stringify(posterProject(doc)));
      const { page, context } = await freshPage();
      try {
        const run = await page.evaluate(({ doc, steps }) => window.renderProfile.run(doc, steps),
          { doc, steps: Number(process.env.PROFILE_STEPS || 18) });
        const { viewport, ...metrics } = run;
        if (count === 1) await writeFile(resolve(output, variant + '-viewport.png'), Buffer.from(viewport.split(',')[1], 'base64'));
        const png = await page.evaluate(d => window.renderProfile.run(d, 0), doc);
        const pngBytes = Buffer.from(png.split(',')[1], 'base64');
        results.push({ variant, count, modelBytes: Buffer.byteLength(JSON.stringify(doc)),
          pngPixels: createHash('sha256').update(PNG.sync.read(pngBytes).data).digest('hex'), ...metrics });
        if (count === 1) await writeFile(resolve(output, variant + '.png'), pngBytes);
        console.error(engine, variant, count, Math.round(run.cold.js), run.warmNavigation.frames.map(x => Math.round(x)).join(','));
      } finally { await context.close(); }
    } catch (error) {
      results.push({ variant, count, error: error.message });
      console.error(engine, variant, count, error.message);
    }
    await writeFile(resolve(output, engine + '.json'), JSON.stringify({
      engine, browser: browser.version(), cpu: cpus()[0].model, headless: true, photoMode, results,
    }, null, 2));
  }
} finally { await browser.close(); }
