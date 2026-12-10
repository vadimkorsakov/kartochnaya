import { parseVectorPath, vectorBounds } from '../../src/exchange/vector-path.mjs';
import { tightVectorPlacement } from '../../src/core/vector-geometry.mjs';
import { BUILTIN_SHAPE_SECTIONS } from '../../src/core/builtin-shapes.mjs';
import { readFile } from 'node:fs/promises';
import { EXCHANGE_FORMAT, EXCHANGE_LIMITS, encodeExchange, typographyEnvelope } from '../../src/exchange/index.mjs';
import { encodeKartochnayaSnapshotWithImages } from '../../src/exchange/adapters/kartochnaya-export.mjs';
import { checkedPayload, inspectZip, writeZip } from '../../src/exchange/zip.mjs';
import { bytes } from '../figma-f5a/fixtures.mjs';
import { decodeRaster } from '../../src/exchange/raster-pixels.mjs';

export const createdAt = '2026-12-06T00:00:00.000Z';
const sections = BUILTIN_SHAPE_SECTIONS;
const flatten = sections.flatMap(({ name, shapes }) => shapes.map(shape => ({ ...shape, section: name })));

function catalogueLayer(shape, index) {
  const line = shape.mode === 'line';
  const layer = {
    id: 'catalogue-' + shape.id, name: shape.name, type: 'vector',
    vectorId: shape.id, vectorD: shape.d, vectorParts: shape.parts, vectorLine: line,
    vectorCapStart: shape.capStart, vectorCapEnd: shape.capEnd, vectorOutlineCaps: shape.outlineCaps,
    vectorRoundable: ['basic0', 'basic1', 'flow2'].includes(shape.id), corner: shape.id === 'basic1' ? 12 : 0,
    x: 10 + index % 12 * 96, y: 10 + Math.floor(index / 12) * 92, w: 80, h: line ? 30 : 76,
    visible: true, locked: false, fillType: line ? 'none' : 'solid', fill: '#8371d4',
    stroke: '#372660', strokeWidth: line ? 4 : 0, strokeStyle: shape.lineStyle,
  };
  return layer;
}

function tight(layer) {
  if (layer.vectorLine) return layer;
  const parts = layer.vectorParts?.length ? layer.vectorParts : [{d:layer.vectorD}];
  const box = vectorBounds(parts.flatMap(part => parseVectorPath(part.d, '/fixture', part.matrix)));
  return { ...layer, ...tightVectorPlacement(layer, box) };
}

export const catalogueStatus = flatten.map(({ id, name, section }) => ({ id, name, section, supported: true }));

export const catalogueFixture = {
  id: 'catalogue', type: 'card', title: 'Каталог КАРТОЧНОЙ', width: 1160,
  height: Math.ceil(catalogueStatus.length / 12) * 92 + 20,
  elements: flatten.map((shape, index) => tight(catalogueLayer(shape, index))),
};

export const lineFixture = {
  id:'qa-lines', type:'card', title:'QA-07 · Контрольные линии', width:950, height:760,
  background:'#fbf9ff',
  elements:flatten.filter(shape => shape.mode === 'line').map((shape,index) => ({
    ...catalogueLayer(shape,index), x:70 + index%3*300, y:30 + Math.floor(index/3)*146,
    w:210, h:80, strokeWidth:6, rotation:index%3===2 ? -13 : 0,
    flipX:index%4===2, opacity:index%4===3 ? 62 : 100, strokeOpacity:index%3===1 ? 76 : 100,
  })),
};
const paints = {
  id: 'paints', type: 'card', title: 'Заливки и обводки', width: 440, height: 330,
  elements: ['abstract7', 'basic1', 'basic2', 'line1', 'line2'].map((id, i) => {
    const layer = catalogueLayer(flatten.find(shape => shape.id === id), i);
    return {
      ...layer, x: i < 3 ? 15 + i * 145 : 150, y: i < 3 ? 35 : 80 + i * 45, w: 125, h: i < 3 ? 135 : 30,
      ...(i < 3 && {
        fillType: 'gradient', gradientMode: i === 1 ? 'radial' : 'linear', fillOpacity: 83,
        gradientStart: { x: .3, y: .25 }, gradientEnd: { x: .9, y: .8 },
        gradientStops: [
          { pos: 0, color: '#34d399', alpha: 30 }, { pos: 45, color: '#0284c7', alpha: 85 },
          { pos: 100, color: '#7c3aed', alpha: 70 },
        ],
        strokeWidth: 4, strokeOpacity: 68, strokeStyle: ['dashed', 'solid', 'dotted'][i],
        rotation: i === 0 ? 13 : 0, flipX: i === 0,
      }),
    };
  }),
};

const photo = { id: 'photo', type: 'image', name: 'Фото', x: 10, y: 15, w: 124, h: 144,
  visible: true, fillType: 'image', imageSrc: 'data:image/png;base64,' + bytes('alpha.png').toString('base64') };
const images = {
  id: 'images', type: 'card', title: 'FIT, FILL и Crop', width: 620, height: 205,
  elements: [{ ...photo, imageFit: 'fit' },
    { ...photo, id: 'fill', name: 'Заполнение', x: 157, imageFit: 'fill' },
    { ...photo, id: 'crop', name: 'Ручное кадрирование', x: 310, imageFit: 'crop', cropX: 6, cropY: 9, cropZoom: 1.2, cropRotation: 17 },
    { ...catalogueLayer(flatten.find(shape => shape.id === 'abstract7'), 0),
      x: 470, y: 14, w: 136, h: 144, name: 'Фото в цветке с отверстием', fillType: 'image', imageFit: 'crop',
      imageSrc: photo.imageSrc, cropZoom: 1.1, cropRotation: -13, fillOpacity: 76 }],
};

const typography = {
  id: 'gradient-text', title: 'Градиентный текст', type: 'card', width: 420, height: 210,
  elements: [{
    id: 'text', type: 'text', name: 'Градиент · смена кегля', visible: true,
    x: 22, y: 30, w: 370, h: 130, fontFamily: 'Arial', fontSize: 24, lineHeight: 1.24,
    text: 'Gradient type 👩‍🚀\nСмешанный кегль и прозрачность',
    textRuns: [{ start: 0, end: 8, style: { fontWeight: '700', fontSize: 32 } }],
    fillType: 'gradient', gradientMode: 'linear', fillOpacity: 88,
    gradientStart: { x: .1, y: .1 }, gradientEnd: { x: .9, y: .8 },
    gradientStops: [{ pos: 0, color: '#4338ca', alpha: 85 }, { pos: 100, color: '#091e32', alpha: 60 }],
  }],
};

const effects = {
  id: 'effects', title: 'Размытие и тень', type: 'card', width: 560, height: 220,
  elements: [{ id: 'shadow', name: 'Внешняя тень', type: 'rect', visible: true, x: 25, y: 30, w: 140, h: 118,
    fillType: 'solid', fill: '#a48bf1', rotation: 11,
    effects: [{ type: 'dropShadow', color: '#2c1c6b', opacity: 60, x: 9, y: 12, radius: 5 }] },
    { id: 'blur', name: 'Размытие слоя', type: 'circle', visible: true, x: 205, y: 30, w: 150, h: 140,
      fillType: 'solid', fill: '#4aa89e', effects: [{ type: 'layerBlur', radius: 4 }] },
    { id: 'inner-shadow', name: 'Внутренняя тень', type: 'rect', visible: true, x: 400, y: 30, w: 130, h: 140,
      fillType: 'solid', fill: '#fcb886', effects: [{ type: 'innerShadow', radius: 0, x: -8, y: 0, opacity: 50 }] }],
};

const editedEffects = structuredClone(effects);
editedEffects.id = 'effects-edited';
editedEffects.title = 'QA-05 · Правки радиуса, смещения и расширения';
Object.assign(editedEffects.elements[0].effects[0], { radius: 46, x: -35, y: 36, spread: 13, opacity: 80 });
editedEffects.elements[1].effects[0].radius = 120;
Object.assign(editedEffects.elements[2].effects[0], { radius: 18, x: 35, y: -36 });

const emoji = structuredClone(typography);
emoji.id = 'emoji-gradient';
emoji.title = 'QA-03 · ZWJ и variation selector в градиенте';
Object.assign(emoji.elements[0], {
  fontFamily: 'Roboto', fontSize: 44, text: 'Шрифт 👩‍🚀 ✈️\nГрадиент', textRuns: [{ start: 6, end: 11, style: { fontWeight: '700' } }],
  gradientStops: [{ pos: 0, color: '#202020', alpha: 50 }, { pos: 100, color: '#6f6f6f', alpha: 100 }],
});

const recovery = {
  id: 'f7-recovery', type: 'card', title: 'F7 · Семантика фигур и текста', width: 640, height: 440,
  background: '#f4f1ff',
  elements: [
    tight({ ...catalogueLayer(flatten.find(shape => shape.id === 'abstract7'), 0), x: 20, y: 30, w: 105, h: 105 }),
    tight({ ...catalogueLayer(flatten.find(shape => shape.id === 'basic1'), 1), x: 170, y: 30, w: 125, h: 105 }),
    { ...catalogueLayer(flatten.find(shape => shape.id === 'line12'), 2), x: 355, y: 40, w: 210, h: 60 },
    { id: 'editable', name: 'Типографика и список', type: 'text', visible: true, x: 24, y: 170, w: 555, h: 108,
      text: '1/2 · 9.30 · 👩‍🚀 ✈️\nСвой маркер', fontFamily: 'Roboto', fontSize: 24, lineHeight: 1.15,
      textColor: '#171b27', fillType: 'solid', typography: { enabled: true, rules: { fractions: true, timeColon: true } },
      textRuns: [{ start: 0, end: 3, style: { baselineShift: 'super' } }],
      paragraphRuns: [{ start: '1/2 · 9.30 · 👩‍🚀 ✈️\n'.length,
        style: { listKind: 'bullet', listMarker: '🔹', listMarkerScale: 140, listMarkerColor: '#5f42d4', listGap: 16 } }] },
    { id: 'autofit', name: 'Автоподбор · 29 px', type: 'text', visible: true, x: 24, y: 310, w: 550, h: 85,
      text: 'Редактируемый размер', fontFamily: 'Roboto', fontSize: 29, lineHeight: 1.15, exchangeAutoFit: true,
      textColor: '#5f42d4', fillType: 'solid', underline: true, underlineDetails: { thickness: 2, offset: 4 } },
  ],
};

const effectStack = {
  id: 'f7-effects', type: 'card', title: 'F7 · Сочетание тени и размытия', width: 430, height: 220,
  elements: [
    { ...effects.elements[0], id: 'translucent', name: 'Полупрозрачная тень и размытие', rotation: 0, opacity: 70,
      effects: [{ type: 'dropShadow', color: '#25104e', opacity: 60, x: 8, y: 8, radius: 5 }, { type: 'layerBlur', radius: 3 }] },
    { ...editedEffects.elements[0], id: 'spread', name: 'Непрозрачная тень со Spread', rotation: 0, x: 240 },
  ],
};

const seriesRecovery = {
  ...recovery, id: 'series-f7', title: 'F8 · Каталог, фото и типографика', activeSlideIndex: 0,
  slides: [
    { id: 'F7-slide-one', label: 'Фигуры и текст' },
    { id: 'F7-slide-two', label: 'Кадрирование', width: images.width, height: images.height,
      background: '#eef0f4', backgroundAlpha: 90, elements: images.elements },
  ],
};

const workingCard = {
  id:'qa-working-card',type:'card',title:'Открытые студии · афиша',width:928,height:1280,
  background:'#f7f0dd',backgroundAlpha:100,
  groups:[
    {id:'campaign',name:'Афиша мероприятия',visible:true,locked:false,parentId:null},
    {id:'hero-group',name:'Основная фотография',visible:true,locked:false,parentId:'campaign'},
  ],
  elements:[
    {id:'margin',name:'Выход за край холста',type:'rect',x:754,y:630,w:235,h:490,
      fillType:'solid',fill:'#5941a6',visible:true,groupId:'campaign',rotation:-5},
    { ...paints.elements[0], id:'gradient-panel',name:'Градиентный акцент',x:64,y:382,w:764,h:300,rotation:0,
      flipX:false,groupId:'hero-group',strokeWidth:0 },
    { ...photo,id:'editorial-image',name:'Фото · масштаб и кадрирование',x:90,y:475,w:678,h:473,
      imageFit:'fill',groupId:'hero-group' },
    {id:'heading',name:'Главный заголовок',type:'text',x:70,y:54,w:813,h:310,groupId:'campaign',
      text:'Открытые студии\nДизайн и печать',fontFamily:'Roboto',fontSize:102,textColor:'#171b27',
      fillType:'solid',lineHeight:'auto',textRuns:[{start:16,end:30,style:{fontSize:82}}],visible:true},
    {id:'date',name:'Дата и адрес',type:'text',x:72,y:1040,w:810,h:155,fontFamily:'Roboto',fontSize:40,
      fillType:'solid',lineHeight:1.15,textColor:'#171b27',visible:true,text:'19 декабря · 18:30\nАрт-пространство, зал 2'},
    { ...lineFixture.elements[5],id:'direction-line',x:609,y:1110,w:215,h:70,rotation:0,flipX:false },
  ],
};
function missingFaces() {
  const base = { font: { family: 'Nimbus Sans', style: 'Regular' }, size: 28, lineHeight: 1.2, letterSpacing: 0,
    decoration: 'NONE', fill: { color: '#14182c', opacity: 1 } };
  const value = 'Regular\nBold Italic\nMedium';
  const layer = {
    id: 'roboto', name: 'Недоступные семейства', kind: 'text', visible: true, locked: false, opacity: 1,
    w: 340, h: 160, transform: [[1, 0, 20], [0, 1, 20]],
    text: { value, base, align: 'LEFT', vertical: 'TOP', runs: [
      { ...base, start: 8, end: 19, font: { family: 'QA unavailable face', style: 'Bold Italic' } },
      { ...base, start: 20, end: 26, font: { family: 'QA unavailable face', style: 'Medium' } },
    ] },
  };
  const documents = [{ id: 'roboto-fallback', name: 'QA-04 · Подстановки Roboto', kind: 'card',
    slides: [{ id: 'roboto-slide', name: 'Подстановки', width: 380, height: 200, nodes: [layer] }] }];
  return encodeExchange({ format: EXCHANGE_FORMAT, ...typographyEnvelope(documents), createdAt,
    producer: { id: 'figma', version: 'desktop-qa' }, documents, assets: [], diagnostics: [] }).bytes;
}

export function autoLeadingPackage() {
  const base = { font: { family: 'Inter', style: 'Regular' }, size: 20, lineHeight: 'auto', letterSpacing: 0,
    decoration: 'NONE', fill: { color: '#120f23', opacity: 1 } };
  const layer = {
    id: 'auto-text', name: 'Межстрочный интервал AUTO', kind: 'text', visible: true, locked: false, opacity: 1,
    w: 250, h: 130, transform: [[1, 0, 20], [0, 1, 20]],
    text: { value: 'Inter 20\nInter 32', base, runs: [{ ...base, start: 9, end: 17, size: 32 }], align: 'LEFT', vertical: 'TOP' },
  };
  const documents = [{ id: 'auto', name: 'AUTO · нативные метрики', kind: 'card',
    slides: [{ id: 'auto', name: 'AUTO', width: 310, height: 180, nodes: [layer] }] }];
  return encodeExchange({ format: EXCHANGE_FORMAT, ...typographyEnvelope(documents), createdAt,
    producer: { id: 'figma', version: 'desktop-qa' }, documents, assets: [], diagnostics: [] }).bytes;
}

function unknownCapability(bytes) {
  const source = inspectZip(bytes, EXCHANGE_LIMITS);
  const files = new Map([...source].map(([path, entry]) => [path, checkedPayload(entry)]));
  const manifest = JSON.parse(new TextDecoder().decode(files.get('manifest.json')));
  manifest.requiredCapabilities.push('shape.unknown-test');
  files.set('manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
  return writeZip(files, EXCHANGE_LIMITS);
}

export async function extendedFixtures(write) {
  for (const [prefix, doc] of [['A-catalogue', catalogueFixture], ['QA-07-lines', lineFixture], ['QA-09-working-card', workingCard], ['B-paints', paints], ['C-images', images],
    ['D-text-gradient', typography], ['P2-effects', effects], ['QA-03-emoji', emoji], ['QA-05-edited-effects', editedEffects],
    ['F7-recovery', recovery], ['G-effect-stack', effectStack], ['H-series-f7', seriesRecovery]]) {
    const result = await encodeKartochnayaSnapshotWithImages(doc, { createdAt, allSlides: true, validatePixels: decodeRaster });
    if (!result.ok) throw Error(prefix + ': ' + JSON.stringify(result.diagnostics));
    await write('fixtures/' + prefix + '.kartofx', result.bytes);
  }
  const auto = autoLeadingPackage();
  await write('fixtures/F-auto.kartofx', auto);
  await write('fixtures/QA-04-roboto.kartofx', missingFaces());
  await write('fixtures/G-unknown-capability.kartofx', unknownCapability(auto));
  await write('catalogue-status.json', JSON.stringify(catalogueStatus, null, 2) + '\n');
}
