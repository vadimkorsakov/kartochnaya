import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createBackup, readBackup, sha256 } from '../../src/backup/archive.mjs';
import { BUILTIN_SHAPE_SECTIONS } from '../../src/core/builtin-shapes.mjs';
import { listMarkerLibraryKey } from '../../src/storage/list-marker-library.mjs';

const pngRed = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mP8z8BQjwAEhgYGAJ+QBP8R10E0AAAAAElFTkSuQmCC';
const pngBlue = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mNk+M9QjwAEhgYGAAKAAv8J4mPAAAAAAElFTkSuQmCC';
const pngUnused = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mNgYGBgYAAAAAMAAQIBgB4LAAAAAElFTkSuQmCC';

const dejavu = await readFile(new URL('../../tests/fixtures/fonts/DejaVuSans.ttf', import.meta.url));
const tplFontData = 'data:font/ttf;base64,' + dejavu.toString('base64');
const cardFontData = 'data:font/ttf;base64,' + Buffer.concat([dejavu, Buffer.from('\0ACC')]).toString('base64');

const projA = {
  id: 'acc-proj-a',
  name: 'Маркетплейс Осень',
  cover: '',
  resourceFolders: [
    { id: 'acc-f1', parentId: null, name: 'Материалы' },
    { id: 'acc-f2', parentId: 'acc-f1', name: 'Сезон' },
    { id: 'acc-f3', parentId: 'acc-f2', name: 'Осень' },
    { id: 'acc-f-unused', parentId: null, name: 'Старые фото' },
  ],
  resources: [
    { id: 'acc-r1', name: 'плашка.png', folderId: 'acc-f3', src: pngRed },
    { id: 'acc-r2', name: 'стикер.png', folderId: 'acc-f2', src: pngBlue },
    { id: 'acc-r-unused', name: 'архив.png', folderId: 'acc-f-unused', src: pngUnused },
  ],
};

const projB = {
  id: 'acc-proj-b',
  name: 'Блог и обложки',
  cover: '',
  resourceFolders: [],
  resources: [],
};

const projEmpty = {
  id: 'acc-proj-empty',
  name: 'Заготовка без документов',
  cover: '',
  resourceFolders: [{ id: 'acc-fe1', parentId: null, name: 'Логотипы' }],
  resources: [{ id: 'acc-re1', folderId: 'acc-fe1', name: 'logo.png', src: pngBlue }],
};

const tplSingle = {
  id: 'acc-tpl-1',
  projectId: 'acc-proj-a',
  type: 'template',
  title: 'Шаблон обложки',
  width: 1080,
  height: 1350,
  background: '#f5f2eb',
  elements: [
    { id: 'acc-e1', type: 'rect', name: 'Плашка', x: 60, y: 60, w: 960, h: 420, fillType: 'solid', fill: '#ab92fb', opacity: 100, visible: true, locked: false },
    { id: 'acc-e2', type: 'image', name: 'Фото', x: 60, y: 520, w: 460, h: 460, imageSrc: pngRed, fillType: 'image', imageFit: 'fill', opacity: 100, visible: true, locked: false },
    { id: 'acc-e3', type: 'text', name: 'Заголовок', x: 60, y: 1020, w: 960, h: 160, text: 'Новая коллекция', fontFamily: 'C1 Acceptance Sans', fontWeight: '400', fontStyle: 'normal', fontSize: 64, textColor: '#16171a', fillType: 'solid', opacity: 100, visible: true, locked: false },
  ],
};

const s1 = {
  id: 'acc-s1', width: 1080, height: 1350, background: '#ffffff', groups: [],
  elements: [
    { id: 'acc-s1-bg', type: 'rect', name: 'Фон-плашка', x: 48, y: 48, w: 984, h: 300, fillType: 'solid', fill: '#22252b', opacity: 100, visible: true, locked: false },
    { id: 'acc-s1-t', type: 'text', name: 'Заголовок слайда', x: 80, y: 110, w: 900, h: 140, text: 'Серия шаблонов · Слайд 1', fontFamily: 'C1 Acceptance Sans', fontWeight: '400', fontStyle: 'normal', fontSize: 56, textColor: '#ffffff', fillType: 'solid', opacity: 100, visible: true, locked: false },
  ],
};
const s2 = {
  id: 'acc-s2', width: 1080, height: 1350, background: '#eef1f7', groups: [],
  elements: [
    { id: 'acc-s2-img', type: 'image', name: 'Стикер', x: 100, y: 100, w: 400, h: 400, imageSrc: pngBlue, fillType: 'image', imageFit: 'fill', opacity: 100, visible: true, locked: false },
    { id: 'acc-s2-t', type: 'text', name: 'Описание', x: 100, y: 560, w: 880, h: 140, text: 'Слайд 2 серии', fontFamily: 'C1 Acceptance Sans', fontWeight: '400', fontStyle: 'normal', fontSize: 48, textColor: '#16171a', fillType: 'solid', opacity: 100, visible: true, locked: false },
  ],
};

const tplSeries = {
  id: 'acc-tpl-series',
  projectId: 'acc-proj-a',
  type: 'template',
  title: 'Серия для карточек',
  width: 1080,
  height: 1350,
  background: '#ffffff',
  activeSlideIndex: 0,
  elements: structuredClone(s1.elements),
  groups: [],
  slides: [s1, s2],
};

const card1 = {
  id: 'acc-card-1',
  projectId: 'acc-proj-a',
  type: 'card',
  title: 'Карточка Товар 1',
  width: 1080,
  height: 1350,
  background: '#ffffff',
  elements: [
    { id: 'acc-c1-t', type: 'text', name: 'Артикул', x: 60, y: 60, w: 800, h: 120, text: 'Артикул 001', fontFamily: 'C1 Card Only', fontWeight: '400', fontStyle: 'normal', fontSize: 52, textColor: '#111111', fillType: 'solid', opacity: 100, visible: true, locked: false },
  ],
};
const card2 = {
  id: 'acc-card-2',
  projectId: 'acc-proj-a',
  type: 'card',
  title: 'Карточка Товар 2',
  width: 1080,
  height: 1350,
  background: '#ffffff',
  elements: [],
};
const tplB = {
  id: 'acc-tpl-b',
  projectId: 'acc-proj-b',
  type: 'template',
  title: 'Шаблон статьи',
  width: 1200,
  height: 630,
  background: '#1e1d27',
  elements: [],
};
const cardB = {
  id: 'acc-card-b',
  projectId: 'acc-proj-b',
  type: 'card',
  title: 'Карточка поста',
  width: 1200,
  height: 630,
  background: '#1e1d27',
  elements: [],
};

const shapes = structuredClone(BUILTIN_SHAPE_SECTIONS);
shapes.push({
  name: 'Приёмка C1',
  shapes: [{ id: 'acc-badge', name: 'Штамп приёмки', d: 'M 10 10 H 90 V 90 H 10 Z' }],
});

const backup = await createBackup({
  projects: [projA, projB, projEmpty],
  docs: [tplSingle, tplSeries, card1, card2, tplB, cardB],
  fonts: [
    { id: 'acc-font-tpl', name: 'C1 Acceptance Sans', family: 'C1 Acceptance Sans', weight: 400, style: 'normal', data: tplFontData },
    { id: 'acc-font-card', name: 'C1 Card Only', family: 'C1 Card Only', weight: 400, style: 'normal', data: cardFontData },
  ],
  settings: [
    { key: listMarkerLibraryKey, markers: ['•', '❖', '⚑'] },
    { key: 'shapes-v1', sections: shapes },
  ],
}, {
  now: new Date('2026-12-13T00:00:00.000Z'),
  backupId: 'c1-acceptance-sample-v1',
});

await readBackup(backup.bytes);
const outPath = resolve(process.argv[2] || 'dist/c1-acceptance-sample.zip');
await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, backup.bytes);
console.log(`Generated ${outPath} (${backup.bytes.byteLength} bytes, SHA-256 ${await sha256(backup.bytes)})`);
