import { createSyntheticPng } from './thumbnail.mjs';
import { typographyDefaults, nbspDefaults } from '../../src/model/text-typography.mjs';

function bytesToBase64(bytes) {
  if (typeof Buffer === 'function') return Buffer.from(bytes).toString('base64');
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function pngDataUrl(opts) {
  return 'data:image/png;base64,' + bytesToBase64(createSyntheticPng(opts));
}

function syntheticFontDataUrl() {
  // Valid deterministic non-empty font payload bytes for package externalization testing.
  const header = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00, 0x6b, 0x61, 0x72, 0x74, 0x6f, 0x43, 0x30, 0x21]);
  const buf = new Uint8Array(512);
  buf.set(header, 0);
  for (let i = header.length; i < buf.length; i++) buf[i] = (i * 31 + 7) & 255;
  return 'data:font/woff2;base64,' + bytesToBase64(buf);
}

export const SYNTHETIC_PROJECT_ID = 'c0-exp-project-1';

export function syntheticProject(projectId = SYNTHETIC_PROJECT_ID) {
  return {
    id: projectId,
    name: 'C0 Экспериментальный проект',
    cover: '',
    resources: [],
    resourceFolders: [],
    exportCounters: { card: 2 },
    createdAt: 1730000000000,
    updatedAt: 1730000100000,
  };
}

export function singleCardFixture(projectId = SYNTHETIC_PROJECT_ID) {
  return {
    name: 'single-card',
    doc: {
      id: 'c0-doc-single-card',
      projectId,
      title: 'Одиночная карточка · C0',
      type: 'card',
      hasCustomName: true,
      width: 1080,
      height: 1350,
      background: '#161822',
      backgroundAlpha: 100,
      palette: ['#161822', '#6546b8', '#f3efff'],
      rulers: [{ axis: 'y', pos: 120 }],
      groups: [],
      elements: [
        {
          id: 'sc-bg-rect',
          type: 'rect',
          name: 'Фоновая плашка',
          x: 60, y: 80, w: 960, h: 520,
          rotation: 0, opacity: 100, visible: true, locked: false,
          fillType: 'gradient', gradientMode: 'linear',
          gradientStart: [0, 0], gradientEnd: [1, 1],
          gradientStops: [
            { pos: 0, color: '#6546b8', alpha: 100 },
            { pos: 1, color: '#2b1e4a', alpha: 100 },
          ],
          fill: '#6546b8', fill2: '#2b1e4a', fillOpacity: 100,
          stroke: '#b99aff', strokeWidth: 3, strokeOpacity: 80, corner: 36,
        },
        {
          id: 'sc-title',
          type: 'text',
          name: 'Заголовок',
          isTitleLayer: true,
          x: 100, y: 660, w: 880, h: 240,
          rotation: 0, opacity: 100, visible: true, locked: false,
          text: 'Новая коллекция осень-зима',
          fontFamily: 'Roboto', fontWeight: '700', fontStyle: 'normal',
          fontSize: 64, textColor: '#f3efff', textAlign: 'left', verticalAlign: 'top',
          lineHeight: 1.15, letterSpacing: 0,
        },
      ],
      createdAt: 1730001000000,
      updatedAt: 1730002000000,
    },
    fonts: [],
    listMarkers: [],
    shapeCatalog: [],
  };
}

export function seriesCardFixture(projectId = SYNTHETIC_PROJECT_ID) {
  const sharedAsset = pngDataUrl({ width: 96, height: 96, bgHex: '#252136', accentHex: '#9673ed', barHex: '#f8f2ff' });
  const slide1 = {
    id: 'c0-slide-1',
    label: 'Слайд 1',
    width: 1080, height: 1350,
    background: '#f7f5ff', backgroundAlpha: 100,
    palette: ['#f7f5ff', '#312352'],
    rulers: [],
    groups: [],
    elements: [
      {
        id: 'ser-img-1', type: 'image', name: 'Обложка серии',
        x: 90, y: 90, w: 900, h: 700, rotation: 0, opacity: 100, visible: true, locked: false,
        imageSrc: sharedAsset, imageFit: 'fill', cropX: 0, cropY: 0, cropZoom: 1, cropRotation: 0,
      },
      {
        id: 'ser-txt-1', type: 'text', name: 'Подпись 1', isTitleLayer: true,
        x: 90, y: 840, w: 900, h: 200, rotation: 0, opacity: 100, visible: true, locked: false,
        text: 'Серия из 3 холстов', fontFamily: 'Roboto', fontWeight: '700', fontStyle: 'normal',
        fontSize: 56, textColor: '#1f1833', textAlign: 'center', verticalAlign: 'middle',
      },
    ],
    createdAt: 1730003000000,
  };
  const slide2 = {
    id: 'c0-slide-2',
    label: 'Слайд 2 (квадрат)',
    width: 1080, height: 1080,
    background: '#211c30', backgroundAlpha: 100,
    palette: ['#211c30', '#e2b1ff'],
    rulers: [],
    groups: [],
    elements: [
      {
        id: 'ser-img-2', type: 'image', name: 'Повторный ресурс',
        x: 140, y: 140, w: 800, h: 520, rotation: 0, opacity: 90, visible: true, locked: false,
        imageSrc: sharedAsset, imageFit: 'fit', cropX: 0, cropY: 0, cropZoom: 1, cropRotation: 0,
      },
    ],
    createdAt: 1730003001000,
  };
  const slide3 = {
    id: 'c0-slide-3',
    label: 'Слайд 3 (сторис)',
    width: 1080, height: 1920,
    background: '#12151a', backgroundAlpha: 100,
    palette: ['#12151a', '#d9ff00'],
    rulers: [],
    groups: [],
    elements: [
      {
        id: 'ser-shape-3', type: 'star', name: 'Акцент',
        x: 240, y: 400, w: 600, h: 600, rotation: 15, opacity: 100, visible: true, locked: false,
        fillType: 'solid', fill: '#d9ff00', fillOpacity: 100, stroke: '#ffffff', strokeWidth: 4,
      },
    ],
    createdAt: 1730003002000,
  };
  return {
    name: 'series-card',
    doc: {
      id: 'c0-doc-series',
      projectId,
      title: 'Серия из трёх холстов · C0',
      type: 'card',
      hasCustomName: true,
      width: slide1.width,
      height: slide1.height,
      background: slide1.background,
      backgroundAlpha: slide1.backgroundAlpha,
      palette: slide1.palette,
      rulers: slide1.rulers,
      groups: slide1.groups,
      elements: JSON.parse(JSON.stringify(slide1.elements)),
      slides: [slide1, slide2, slide3],
      activeSlideIndex: 0,
      createdAt: 1730003000000,
      updatedAt: 1730004000000,
    },
    fonts: [],
    listMarkers: [],
    shapeCatalog: [],
  };
}

export function templateFixture(projectId = SYNTHETIC_PROJECT_ID) {
  return {
    name: 'template',
    doc: {
      id: 'c0-doc-template',
      projectId,
      title: 'Шаблон карточки товара · C0',
      type: 'template',
      width: 1080,
      height: 1350,
      background: '#ffffff',
      backgroundAlpha: 100,
      palette: ['#ffffff', '#2d243b', '#8d6ee6'],
      rulers: [{ axis: 'x', pos: 64 }, { axis: 'x', pos: 1016 }],
      groups: [{ id: 'tpl-grp-1', name: 'Бейдж', parentId: null, visible: true, locked: false }],
      elements: [
        {
          id: 'tpl-badge-bg', type: 'rect', name: 'Подложка бейджа', groupId: 'tpl-grp-1',
          x: 64, y: 64, w: 320, h: 72, rotation: 0, opacity: 100, visible: true, locked: false,
          fillType: 'solid', fill: '#8d6ee6', fillOpacity: 100, corner: 16,
        },
        {
          id: 'tpl-badge-txt', type: 'text', name: 'Текст бейджа', groupId: 'tpl-grp-1', isTitleLayer: true,
          x: 84, y: 78, w: 280, h: 44, rotation: 0, opacity: 100, visible: true, locked: false,
          text: 'ХИТ ПРОДАЖ', fontFamily: 'Roboto', fontWeight: '700', fontStyle: 'normal',
          fontSize: 28, textColor: '#ffffff', textAlign: 'center', verticalAlign: 'middle',
        },
      ],
      createdAt: 1730005000000,
      updatedAt: 1730006000000,
    },
    fonts: [],
    listMarkers: [],
    shapeCatalog: [],
  };
}

export function rasterAndMasksFixture(projectId = SYNTHETIC_PROJECT_ID) {
  const photo = pngDataUrl({ width: 128, height: 128, bgHex: '#35495e', accentHex: '#42b883', barHex: '#ffffff' });
  const rasterBrush = pngDataUrl({ width: 120, height: 90, bgHex: '#1f1b2e', accentHex: '#ff7b54', barHex: '#ffd56b' });
  const mask1 = pngDataUrl({ width: 120, height: 120, bgHex: '#ffffff', accentHex: '#000000', barHex: '#808080' });
  const fxMask = pngDataUrl({ width: 120, height: 120, bgHex: '#000000', accentHex: '#ffffff', barHex: '#ffffff' });
  return {
    name: 'raster-and-masks',
    doc: {
      id: 'c0-doc-raster-masks',
      projectId,
      title: 'Растр и маски · C0',
      type: 'card',
      hasCustomName: true,
      width: 1080,
      height: 1350,
      background: '#14131a',
      backgroundAlpha: 100,
      palette: ['#14131a', '#42b883'],
      rulers: [],
      groups: [],
      elements: [
        {
          id: 'rm-photo', type: 'image', name: 'Фото с маской',
          x: 80, y: 80, w: 920, h: 760, rotation: 0, opacity: 100, visible: true, locked: false,
          imageSrc: photo, imageFit: 'crop', cropX: 0.1, cropY: -0.05, cropZoom: 1.25, cropRotation: 5,
          layerMaskSrc: mask1,
          effects: [
            { id: 'fx-1', type: 'gaussianBlur', enabled: true, radius: 14, maskSrc: fxMask },
          ],
        },
        {
          id: 'rm-raster', type: 'raster', name: 'Растровый слой',
          x: 120, y: 880, w: 840, h: 360, rotation: 0, opacity: 95, visible: true, locked: false,
          rasterSrc: rasterBrush,
        },
      ],
      createdAt: 1730007000000,
      updatedAt: 1730008000000,
    },
    fonts: [],
    listMarkers: [],
    shapeCatalog: [],
  };
}

export function complexRichTextFixture(projectId = SYNTHETIC_PROJECT_ID) {
  const customFont = {
    id: 'c0-font-custom-1',
    family: 'C0 Custom Sans',
    name: 'C0 Custom Sans',
    weight: 600,
    style: 'normal',
    source: 'project',
    data: syntheticFontDataUrl(),
  };
  return {
    name: 'complex-rich-text',
    doc: {
      id: 'c0-doc-rich-text',
      projectId,
      title: 'Сложное форматирование текста · C0',
      type: 'card',
      hasCustomName: true,
      width: 1080,
      height: 1350,
      background: '#fbf9ff',
      backgroundAlpha: 100,
      palette: ['#fbf9ff', '#251a40'],
      rulers: [],
      groups: [],
      elements: [
        {
          id: 'rt-layer-1',
          type: 'text',
          name: 'Rich Text + Шрифт + Маркеры',
          isTitleLayer: true,
          x: 72, y: 120, w: 936, h: 680,
          rotation: 0, opacity: 100, visible: true, locked: false,
          text: 'Первый пункт — «важно»\nВторой пункт с формулой H2O',
          fontFamily: 'C0 Custom Sans',
          fontWeight: '600',
          fontStyle: 'normal',
          fontSize: 42,
          textColor: '#251a40',
          textAlign: 'justify',
          verticalAlign: 'top',
          lineHeight: { unit: 'px', value: 54 },
          letterSpacing: 0.4,
          textRunsBaseFontSize: 42,
          textRuns: [
            { start: 0, end: 12, style: { fontFamily: 'C0 Custom Sans', fontWeight: '700', textColor: '#6546b8', underline: true, underlineDetails: { pattern: 'wavy', thickness: 2.5, offset: 4, color: '#6546b8' } } },
            { start: 26, end: 29, style: { baselineShift: 'sub', fontSize: 28, textCase: 'upper' } },
          ],
          paragraphRuns: [
            { start: 0, end: 22, listKind: 'bullet', listMarker: '✺', listMarkerScale: 110, indent: 24 },
            { start: 23, end: 52, listKind: 'bullet', listMarker: '✺', listMarkerScale: 110, indent: 24 },
          ],
          typography: {
            enabled: true,
            rules: { ...typographyDefaults, quotes: true, emDash: true },
            nbspRules: { ...nbspDefaults },
          },
          textMode: 'path',
          textPathPoints: [{ x: 0, y: 80 }, { x: 450, y: 20 }, { x: 936, y: 80 }],
        },
      ],
      createdAt: 1730009000000,
      updatedAt: 1730010000000,
    },
    fonts: [customFont],
    listMarkers: ['✺'],
    shapeCatalog: [],
  };
}

export function nonFigmaNativeFixture(projectId = SYNTHETIC_PROJECT_ID) {
  const customShape = {
    id: 'c0-shape-badge',
    name: 'Фигурная рамка C0',
    viewBox: '0 0 100 100',
    d: 'M10 10 H90 V90 H10 Z',
  };
  return {
    name: 'non-figma-native',
    doc: {
      id: 'c0-doc-non-figma',
      projectId,
      title: 'Нативные свойства КАРТОЧНОЙ · C0',
      type: 'card',
      hasCustomName: true,
      width: 1080,
      height: 1350,
      background: '#17151f',
      backgroundAlpha: 100,
      palette: ['#17151f', '#8963e8', '#f39873'],
      rulers: [{ axis: 'x', pos: 540 }, { axis: 'y', pos: 675 }],
      groups: [{ id: 'nf-grp-1', name: 'Композиция', parentId: null, collapsed: false, visible: true, locked: false }],
      elements: [
        {
          id: 'nf-base-shape',
          type: 'vector',
          name: 'Источник boundary + клип база',
          groupId: 'nf-grp-1',
          vectorId: 'c0-shape-badge',
          vectorD: 'M10 10 H90 V90 H10 Z',
          vectorViewBox: '0 0 100 100',
          x: 120, y: 140, w: 840, h: 640,
          rotation: 0, opacity: 100, visible: true, locked: false,
          fillType: 'solid', fill: '#8963e8', fillOpacity: 100,
          blendMode: 'difference',
        },
        {
          id: 'nf-clipped-overlay',
          type: 'rect',
          name: 'Обтравленный слой',
          groupId: 'nf-grp-1',
          clipped: true,
          clipBaseId: 'nf-base-shape',
          x: 200, y: 200, w: 680, h: 420,
          rotation: 12, opacity: 80, visible: true, locked: false,
          fillType: 'solid', fill: '#f39873', fillOpacity: 85,
        },
        {
          id: 'nf-boundary-text',
          type: 'text',
          name: 'Живой boundary-текст',
          groupId: 'nf-grp-1',
          isTitleLayer: true,
          x: 140, y: 160, w: 800, h: 600,
          rotation: 0, opacity: 100, visible: true, locked: false,
          text: 'Текст внутри живого контура с личным маркером',
          fontFamily: 'Roboto', fontWeight: '600', fontStyle: 'normal',
          fontSize: 38, textColor: '#ffffff', textAlign: 'left', verticalAlign: 'top',
          textMode: 'boundary',
          pathBoundary: {
            sourceId: 'nf-base-shape',
            padding: 28,
            sourceLast: { x: 120, y: 140, w: 840, h: 640 },
          },
          paragraphRuns: [
            { start: 0, end: 46, listKind: 'bullet', listMarker: '❖', listMarkerScale: 100, indent: 16 },
          ],
        },
        {
          id: 'nf-fx-region',
          type: 'rect',
          name: 'Регион стекла и дисперсии',
          isFxRegion: true,
          x: 80, y: 820, w: 920, h: 380,
          rotation: 0, opacity: 100, visible: true, locked: false,
          fillType: 'none',
          effects: [
            { id: 'fx-glass', type: 'glass', enabled: true, frost: 18, depth: 12, light: 0.65, refraction: 0.42, dispersion: 0.35, surfaceOpacity: 0.7 },
            { id: 'fx-noise', type: 'noise', enabled: true, density: 0.28, amount: 14, seed: 42 },
          ],
        },
        {
          id: 'nf-ink-brush',
          type: 'path',
          name: 'Спрей-кисть',
          x: 160, y: 900, w: 720, h: 240,
          rotation: 0, opacity: 100, visible: false, locked: false,
          inkTool: 'brush',
          inkProfile: 'spray',
          inkPoints: [
            { x: 10, y: 20, r: 8 },
            { x: 180, y: 95, r: 12 },
            { x: 460, y: 40, r: 10 },
          ],
          pathClosed: false,
          stroke: '#d9ff00', strokeWidth: 6,
        },
      ],
      createdAt: 1730011000000,
      updatedAt: 1730012000000,
    },
    fonts: [],
    listMarkers: ['❖'],
    shapeCatalog: [{ name: 'C0 Фигуры', shapes: [customShape] }],
  };
}

export function createAllFixtures(projectId = SYNTHETIC_PROJECT_ID) {
  return [
    singleCardFixture(projectId),
    seriesCardFixture(projectId),
    templateFixture(projectId),
    rasterAndMasksFixture(projectId),
    complexRichTextFixture(projectId),
    nonFigmaNativeFixture(projectId),
  ];
}

export function mutateFixtureForRevision2(fixture, updatedAt = Date.now()) {
  const next = JSON.parse(JSON.stringify(fixture));
  next.doc.title = `${next.doc.title} · рев. 2`;
  next.doc.updatedAt = updatedAt;
  const firstText = (next.doc.elements || []).find(e => e.type === 'text');
  if (firstText) firstText.text = `${firstText.text} [обновлено]`;
  if (Array.isArray(next.doc.slides) && next.doc.slides[0]) {
    const slideText = (next.doc.slides[0].elements || []).find(e => e.type === 'text');
    if (slideText) slideText.text = `${slideText.text} [обновлено]`;
  }
  return next;
}
