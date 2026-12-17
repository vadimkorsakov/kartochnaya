import { analyzeProject } from '../model/project-integrity.mjs';
import { isBuiltinListMarker, validateListMarker } from '../model/list-presets.mjs';
import { collectReferencedFontFaces, selectArchiveFonts, estimateJsonBytes } from '../backup/selective-restore.mjs';
import { isSystemFont, systemFontReference } from '../render/system-fonts.mjs';
import { validateShapeCatalog } from '../core/shape-catalog.mjs';
import { crc32, writeZip, sha256Hex } from '../exchange/zip.mjs';
import { inspectImage } from '../exchange/images.mjs';

export const PACKAGE_FORMAT = 'kartochnaya-document-v1';
export const PACKAGE_EXTENSION = '.kartodoc';
export const PACKAGE_MIME = 'application/vnd.kartochnaya.document+zip';
export const ASSET_REF_PREFIX = 'kartodoc-asset://';

export const DEFAULT_LIMITS = Object.freeze({
  maxExpandedBytes: 160 * 1024 * 1024,
  maxArchiveBytes: 96 * 1024 * 1024,
  maxManifestBytes: 128 * 1024,
  maxDocumentJsonBytes: 16 * 1024 * 1024,
  maxDependenciesBytes: 2 * 1024 * 1024,
  maxAssetBytes: 32 * 1024 * 1024,
  maxAssets: 256,
  maxFontBytes: 16 * 1024 * 1024,
  maxFonts: 32,
  maxPreviewBytes: 2 * 1024 * 1024,
  maxEntries: 300,
});

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const END_SIG = 0x06054b50;
const LOCAL_SIZE = 30;
const CENTRAL_SIZE = 46;
const END_SIZE = 22;
const UTF8_FLAG = 0x0800;
export const MOBILE_LIMITS = Object.freeze({
  ...DEFAULT_LIMITS, maxExpandedBytes: 64 * 1024 * 1024, maxArchiveBytes: 40 * 1024 * 1024,
  maxDocumentJsonBytes: 8 * 1024 * 1024, maxAssetBytes: 16 * 1024 * 1024, maxFontBytes: 8 * 1024 * 1024,
});

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const MIME_TO_EXT = new Map([
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/jpg', 'jpg'],
  ['image/x-png', 'png'],
  ['application/x-font-woff', 'woff'],
  ['application/x-font-woff2', 'woff2'],
  ['font/woff2', 'woff2'],
  ['font/woff', 'woff'],
  ['font/ttf', 'ttf'],
  ['font/otf', 'otf'],
  ['application/font-woff2', 'woff2'],
  ['application/font-woff', 'woff'],
  ['application/x-font-ttf', 'ttf'],
  ['application/x-font-truetype', 'ttf'],
  ['application/x-font-otf', 'otf'],
  ['application/vnd.ms-opentype', 'otf'],
  ['application/font-sfnt', 'bin'],
  ['font/sfnt', 'bin'],
  ['application/x-font-opentype', 'otf'],
  ['application/octet-stream', 'bin'],
]);

function base64ToBytes(base64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64);
  if (typeof Buffer === 'function') return Buffer.from(base64, 'base64');
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  if (typeof Buffer === 'function') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('base64');
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function canvasesOf(doc) {
  return Array.isArray(doc?.slides) && doc.slides.length ? [doc, ...doc.slides] : [doc];
}

export function nativeFilename(title) {
  const clean = String(title || '').normalize('NFKC').replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '').replace(/\.kartodoc$/i, '');
  return 'karto-' + Array.from(clean || 'document').slice(0, 60).join('') + PACKAGE_EXTENSION;
}

function checkStructure(root) {
  let count = 0;
  function visit(value, depth) {
    if (++count > 400000 || depth > 64 || (Array.isArray(value) && value.length > 100000))
      throw Error('Слишком сложная структура .kartodoc');
    if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Недопустимое число');
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) throw Error('Недопустимый ключ JSON');
        visit(value[key], depth + 1);
      }
    }
  }
  visit(root, 0);
}

function checkLinks(items, next) {
  const links = new Map(items.map(item => [item.id, next(item)]));
  for (const id of links.keys()) {
    let current = id, steps = 0;
    while (current) {
      if (++steps > 128 || !links.has(current)) throw Error('Повреждённая или циклическая связь слоёв');
      current = links.get(current);
    }
  }
}

function inspectModel(doc) {
  checkStructure(doc);
  if (!doc?.id || typeof doc.id !== 'string' || !['card','template'].includes(doc.type) ||
      (doc.projectId != null && typeof doc.projectId !== 'string') || (doc.title != null && typeof doc.title !== 'string') ||
      (doc.slides?.length > 500)) throw Error('Некорректный документ .kartodoc');
  const integrity = analyzeProject({ id: doc.projectId || 'standalone', resources: [], resourceFolders: [] }, [doc]);
  const problem = integrity.errors[0] || integrity.warnings.find(w => w.code !== 'invalid-typography');
  if (problem) throw Error('Повреждён документ: ' + problem.code + ' ' + problem.path);
  const vectors = new Set(), personal = new Set(), refs = [];
  function source(owner, key) {
    if (owner[key] == null || owner[key] === '') return;
    if (typeof owner[key] !== 'string') throw Error('Неверная ссылка на изображение');
    refs.push([owner, key]);
  }
  for (const canvas of canvasesOf(doc)) {
    if (['palette','rulers'].some(k => canvas[k] != null && !Array.isArray(canvas[k]))) throw Error('Неверные данные холста');
    if (canvas.elements.length > 5000) throw Error('Слишком много слоёв');
    const ids = new Set(canvas.elements.map(e => e.id));
    if (canvas.groups?.some(group => ids.has(group.id))) throw Error('Повторный ID слоя и группы');
    checkLinks(canvas.groups || [], g => g.parentId);
    checkLinks(canvas.elements, e => e.clipBaseId);
    checkLinks(canvas.elements, e => e.pathBoundary?.sourceId);
    for (const el of canvas.elements) {
      for (const key of ['effects','textRuns','paragraphRuns','gradientStops','vectorParts']) {
        if (el[key] != null && (!Array.isArray(el[key]) || !el[key].every(isObject))) throw Error('Некорректный список ' + key);
      }
      if (typeof el.type !== 'string' || !el.type || (el.type === 'text' && el.text != null && typeof el.text !== 'string') ||
          (el.effects?.length > 256) || (el.vectorParts?.length > 500)) throw Error('Неверные данные слоя');
      if (el.vectorId) vectors.add(el.vectorId);
      for (const key of ['x','y','w','h','rotation','opacity']) {
        if (el[key] != null && (!Number.isFinite(el[key]) || Math.abs(el[key]) > 1e7)) throw Error('Неверная геометрия слоя');
      }
      if (el.type === 'text') {
        for (const style of [el,...(el.textRuns || []).map(run => run.style || run)]) {
          if (!isObject(style) || (style.fontFamily != null && typeof style.fontFamily !== 'string'))
            throw Error('Некорректный стиль текста');
        }
      }
      for (const key of ['imageSrc','rasterSrc','layerMaskSrc']) source(el, key);
      for (const fx of el.effects || []) source(fx, 'maskSrc');
      if (el.type === 'text') for (const style of [el, ...(el.paragraphRuns || [])]) {
        const marker = style.listMarker ?? style.style?.listMarker;
        if (validateListMarker(marker) && !isBuiltinListMarker(marker)) personal.add(marker);
      }
    }
  }
  if (personal.size > 1000 || refs.length > 20000) throw Error('Слишком много зависимостей');
  return { refs, vectors, markers: [...personal], warnings: integrity.warnings.map(w => w.code) };
}

function checkPrefix(prefix, font = false) {
  const match = typeof prefix === 'string' && prefix.length <= 256 &&
    /^data:([\w.+-]+\/[\w.+-]+)?(?:;[\w-]+=[\w.-]+)*;base64,$/i.exec(prefix);
  if (!match) throw Error('Некорректный префикс Data URL');
  const mime = match[1]?.toLowerCase() || 'application/octet-stream';
  const ext = MIME_TO_EXT.get(mime);
  if (!ext || (mime !== 'application/octet-stream' && mime.startsWith('image/') === font)) throw Error('Неподдерживаемый MIME: ' + mime);
  return { mime, ext };
}

function parseDataUrl(url, limit, font = false) {
  const comma = url.indexOf(',');
  const prefix = url.slice(0, comma + 1);
  const { mime, ext } = checkPrefix(prefix, font);
  const data = url.slice(comma + 1);
  if (data.length > 4 * Math.ceil(limit / 3)) throw Error('Превышен размер ресурса');
  if (!data || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) throw Error('Повреждены данные Base64');
  const bytes = base64ToBytes(data);
  const trim = (4 - data.length % 4) % 4;
  if (bytes.length > limit || bytesToBase64(bytes).slice(0, data.length) !== data || trim > 2)
    throw Error('Некорректный размер или кодировка ресурса');
  if (font && trim) throw Error('Некорректное дополнение Base64 шрифта');
  return { prefix, mime, ext, bytes, trim };
}

export function validateImage(bytes, ext, preview = false) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (i, n) => String.fromCharCode(...bytes.subarray(i, i + n));
  let width, height, actual;
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP' && view.getUint32(4, true) + 8 === bytes.length) {
    actual = 'webp';
    const kind = ascii(12, 4);
    if (kind === 'VP8X') {
      width = 1 + (view.getUint32(24, true) & 0xffffff);
      height = 1 + (view.getUint32(26, true) >>> 8);
    } else if (kind === 'VP8L' && bytes[20] === 47) {
      const bits = view.getUint32(21, true);
      width = (bits & 16383) + 1;
      height = ((bits >>> 14) & 16383) + 1;
    } else if (kind === 'VP8 ' && ascii(23, 3) === '\x9d\x01\x2a') {
      width = view.getUint16(26, true) & 16383;
      height = view.getUint16(28, true) & 16383;
    }
  } else if (/^GIF8[79]a$/.test(ascii(0, 6))) {
    actual = 'gif';
    width = view.getUint16(6, true);
    height = view.getUint16(8, true);
  } else {
    const header = inspectImage(bytes, { imageSections: 4096, imageDimension: 8192, imagePixels: 25000000 }, 'image');
    actual = MIME_TO_EXT.get(header.mime);
    ({ width, height } = header);
  }
  if ((ext !== actual && ext !== 'bin') || !width || !height || Math.max(width,height) > 8192 || width*height > 25000000 ||
      (preview && (!['png','webp','jpg'].includes(ext) || Math.max(width,height) > 512)))
    throw Error('Недопустимый формат или размер изображения');
  return actual;
}

function validateFont(font, bytes, ext) {
  const signature = String.fromCharCode(...bytes.subarray(0, 4));
  const actual = new Map([['wOF2','woff2'],['wOFF','woff'],['OTTO','otf'],['\x00\x01\x00\x00','ttf'],['true','ttf']]).get(signature);
  if (!actual || bytes.length < 12 || (ext !== 'bin' && ext !== actual) ||
      ![font.name, font.family].every(v => v == null || (typeof v === 'string' && (v.length <= 512 || !!systemFontReference(v)) && !/[\x00-\x1f]/.test(v))) ||
      !(font.name || font.family) || (font.style && !['normal','italic','oblique'].includes(font.style)) ||
      (font.weight != null && !(Number(font.weight) >= 1 && Number(font.weight) <= 1000)))
    throw Error('Некорректный файл или начертание шрифта');
}

function checkVectors(doc, shapes) {
  const available = new Set(shapes.map(item => item.shape.id));
  for (const canvas of canvasesOf(doc)) for (const layer of canvas.elements) {
    if (layer.type === 'vector' && !layer.vectorD && !layer.vectorParts?.length && !available.has(layer.vectorId))
      throw Error('Отсутствует контур фигуры');
  }
}

export function shapeSections(entries) {
  const groups = new Map();
  for (const { sectionName, shape } of entries) {
    if (!isObject(shape) || !shape.id || typeof shape.id !== 'string' || shape.id.length > 100 ||
        typeof shape.d !== 'string' || shape.d.length > 160000 || shape.parts?.length > 500) throw Error('Некорректная фигура');
    if (!groups.has(sectionName)) groups.set(sectionName, []);
    groups.get(sectionName).push(shape);
  }
  return validateShapeCatalog([...groups].map(([name, shapes]) => ({ name, shapes })));
}

function classifyPackagePath(path) {
  if (path === 'manifest.json') return 'manifest';
  if (path === 'document.json') return 'document';
  if (path === 'dependencies.json') return 'dependencies';
  if (/^assets\/[a-f0-9]{64}\.(?:png|webp|jpg|gif|bin)$/.test(path)) return 'asset';
  if (/^fonts\/[a-f0-9]{64}\.(?:woff2|woff|ttf|otf|bin)$/.test(path)) return 'font';
  if (/^preview\.(?:png|webp|jpg)$/.test(path)) return 'preview';
  throw Error(`Недопустимый путь в пакете .kartodoc: ${path}`);
}

export function inspectDocumentContainer(bytes, limits = DEFAULT_LIMITS) {
  if (!(bytes instanceof Uint8Array) || bytes.length < END_SIZE || bytes.length > limits.maxArchiveBytes) {
    throw Error('Некорректный контейнер .kartodoc или превышен бюджет памяти');
  }
  const eof = bytes.length - END_SIZE;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = at => view.getUint16(at, true);
  const u32 = at => view.getUint32(at, true);
  if (u32(eof) !== END_SIG || u16(eof + 20) !== 0) throw Error('Повреждён конец каталога .kartodoc');
  const count = u16(eof + 10);
  if (!count || count === 0xffff || count > limits.maxEntries || u16(eof + 4) || u16(eof + 6) || u16(eof + 8) !== count) {
    throw Error('Некорректное число записей .kartodoc');
  }
  const centralStart = u32(eof + 16);
  const centralSize = u32(eof + 12);
  if (centralStart + centralSize !== eof) throw Error('Повреждён центральный каталог .kartodoc');

  const entries = new Map();
  let central = centralStart;
  let nextLocal = 0;
  let assetCount = 0;
  let fontCount = 0;

  for (let i = 0; i < count; i++) {
    if (central + CENTRAL_SIZE > eof || u32(central) !== CENTRAL_SIG) throw Error('Повреждена запись каталога .kartodoc');
    const nameSize = u16(central + 28);
    if (nameSize < 1 || nameSize > 128 || central + CENTRAL_SIZE + nameSize > eof) throw Error('Некорректный путь в .kartodoc');
    const path = decoder.decode(bytes.subarray(central + CENTRAL_SIZE, central + CENTRAL_SIZE + nameSize));
    if (path.length !== nameSize) throw Error('Некорректная кодировка пути');
    const kind = classifyPackagePath(path);
    if (entries.has(path)) throw Error(`Повторный путь в .kartodoc: ${path}`);
    if (i === 0 && kind !== 'manifest') throw Error('manifest.json должен быть первой записью .kartodoc');

    const needed = u16(central + 6);
    const flags = u16(central + 8);
    const method = u16(central + 10);
    const extraLen = u16(central + 30);
    const commentLen = u16(central + 32);
    const diskStart = u16(central + 34);
    const intAttr = u16(central + 36);
    const extAttr = u32(central + 38);
    const host = u16(central + 4) >>> 8;
    const unixMode = extAttr >>> 16;

    if (method !== 0) throw Error(`Сжатие не поддерживается в .kartodoc (${path})`);
    if (![10, 20].includes(needed) || (flags & ~UTF8_FLAG) || extraLen || commentLen || diskStart || (intAttr & ~1)) {
      throw Error(`Недопустимые флаги или поля в .kartodoc (${path})`);
    }
    if ((extAttr & 0x18) || ![0, 3].includes(host) || (unixMode && (unixMode & 0xf000) !== 0x8000)) {
      throw Error(`Недопустимые атрибуты файла в .kartodoc (${path})`);
    }

    const crc = u32(central + 16);
    const packed = u32(central + 20);
    const expanded = u32(central + 24);
    if (packed === 0 || packed !== expanded || packed === 0xffffffff) throw Error(`Неверный размер записи .kartodoc (${path})`);

    if (kind === 'manifest' && expanded > limits.maxManifestBytes) throw Error('Превышен размер manifest.json');
    if (kind === 'document' && expanded > limits.maxDocumentJsonBytes) throw Error('Превышен размер document.json');
    if (kind === 'dependencies' && expanded > limits.maxDependenciesBytes) throw Error('Превышен размер dependencies.json');
    if (kind === 'preview' && expanded > limits.maxPreviewBytes) throw Error('Превышен размер preview');
    if (kind === 'asset') {
      if (++assetCount > limits.maxAssets) throw Error('Превышено число ресурсов в .kartodoc');
      if (expanded > limits.maxAssetBytes) throw Error('Превышен размер ресурса в .kartodoc');
    }
    if (kind === 'font') {
      if (++fontCount > limits.maxFonts) throw Error('Превышено число шрифтов в .kartodoc');
      if (expanded > limits.maxFontBytes) throw Error('Превышен размер шрифта в .kartodoc');
    }

    const offset = u32(central + 42);
    if (offset !== nextLocal || offset + LOCAL_SIZE + nameSize > centralStart) throw Error(`Нарушена разметка .kartodoc (${path})`);
    if (u32(offset) !== LOCAL_SIG || u16(offset + 4) !== needed || u16(offset + 6) !== flags ||
        u16(offset + 8) !== method || u16(offset + 26) !== nameSize || u16(offset + 28) !== 0) {
      throw Error(`Повреждён локальный заголовок .kartodoc (${path})`);
    }
    if (u32(offset + 10) !== u32(central + 12) || u32(offset + 14) !== crc || u32(offset + 18) !== packed || u32(offset + 22) !== expanded) {
      throw Error(`Расхождение заголовков .kartodoc (${path})`);
    }
    for (let k = 0; k < nameSize; k++) {
      if (bytes[offset + LOCAL_SIZE + k] !== bytes[central + CENTRAL_SIZE + k]) throw Error(`Несовпадение имени записи (${path})`);
    }

    const dataStart = offset + LOCAL_SIZE + nameSize;
    const dataEnd = dataStart + packed;
    if (dataEnd > centralStart) throw Error(`Выход за границы .kartodoc (${path})`);
    entries.set(path, { path, kind, crc, bytes: bytes.subarray(dataStart, dataEnd) });
    central += CENTRAL_SIZE + nameSize;
    nextLocal = dataEnd;
  }

  if (central !== eof || nextLocal !== centralStart) throw Error('Обнаружены лишние данные в контейнере .kartodoc');
  if (!entries.has('manifest.json') || !entries.has('document.json') || !entries.has('dependencies.json')) {
    throw Error('Пакет .kartodoc неполный: отсутствуют обязательные JSON-записи');
  }
  return entries;
}

function normalizeMergedRevisionIds(value, revisionId, parentRevisionId, maxCount = 16) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxCount) throw Error('Некорректный список объединённых ревизий');
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || !item || encoder.encode(item).length > 114 ||
        item === revisionId || item === parentRevisionId || seen.has(item))
      throw Error('Некорректный ID объединённой ревизии');
    seen.add(item);
  }
  return [...seen];
}

export async function packDocumentPackage({
  doc,
  project = null,
  fonts = [],
  shapeCatalog = [],
  preview = null,
  revisionId = globalThis.crypto?.randomUUID?.() || `rev-${Date.now()}`,
  parentRevisionId = null,
  mergedRevisionIds = [],
  restoredFromRevisionId = null,
  packageId = globalThis.crypto?.randomUUID?.() || `pkg-${Date.now()}`,
  now = new Date(),
  appVersion = '0.45',
  limits = DEFAULT_LIMITS,
} = {}) {
  if (estimateJsonBytes(doc) > limits.maxExpandedBytes) throw Error('Документ превышает лимит памяти устройства');
  // The root and active slide may share objects in an in-memory model.
  // Keep the large URL strings, copy only the owners we are going to edit.
  const cloned = { ...doc };
  if (Array.isArray(doc?.slides)) cloned.slides = doc.slides.map(slide => ({ ...slide }));
  for (const canvas of canvasesOf(cloned)) {
    if (Array.isArray(canvas.elements)) canvas.elements = canvas.elements.map(layer => {
      if (!isObject(layer)) return layer;
      const copy = { ...layer };
      if (Array.isArray(layer.effects)) copy.effects = layer.effects.map(fx => isObject(fx) ? { ...fx } : fx);
      return copy;
    });
  }
  const { refs, markers, vectors, warnings } = inspectModel(cloned);
  const shapes = shapeCatalog.flatMap(section => section.shapes.filter(shape => vectors.has(shape.id))
    .map(shape => ({ sectionName: section.name, shape })));
  checkVectors(doc,shapes);
  shapeSections(shapes);
  const families = new Set(collectReferencedFontFaces([doc]).map(face => face.family.toLowerCase()));
  const candidates = fonts.filter(f => [f.family,f.name].some(name => families.has(name?.toLowerCase())));
  const selection = selectArchiveFonts(candidates, [doc], 'needed');
  warnings.push(...selection.warnings);
  if (selection.referencedFaces.some(face => isSystemFont(face.family) && !selection.selected.some(font =>
      font.family === face.family && String(font.weight) === face.weight && font.style === face.style)))
    warnings.push('Системные шрифты без файлов сохранены как ссылки. На другом устройстве возможна замена.');
  const binaryEntries = new Map(), cache = new Map(), assetMeta = {};
  let assetBytes = 0, fontBytes = 0, savedBytes = 0, variants = false;
  let removedBytes = 0;
  for (const [owner,key] of refs) {
    const url = owner[key];
    if (!cache.has(url)) {
      const { bytes, prefix, mime, ext, trim } = parseDataUrl(url, limits.maxAssetBytes);
      const hash = sha256Hex(bytes);
      validateImage(bytes, ext);
      let meta = assetMeta[hash];
      if (!meta) {
        const path = 'assets/' + hash + '.' + ext;
        binaryEntries.set(path, bytes);
        assetBytes += bytes.length;
        meta = assetMeta[hash] = { path, mime, prefix, bytes: bytes.length };
        if (binaryEntries.size > limits.maxAssets || assetBytes > limits.maxArchiveBytes) throw Error('Превышен лимит ресурсов');
      }
      let ref = ASSET_REF_PREFIX + hash;
      if (prefix !== meta.prefix || trim) {
        variants = true;
        meta.variants ||= [];
        ref += '#' + meta.variants.push({ prefix, trim });
      }
      cache.set(url, { ref, size: bytes.length });
    }
    const cached = cache.get(url);
    removedBytes += url.length - cached.ref.length;
    owner[key] = cached.ref;
    savedBytes += cached.size;
  }
  const docBytes = encoder.encode(JSON.stringify(cloned));
  if (docBytes.length > limits.maxDocumentJsonBytes) throw Error('document.json превышает лимит .kartodoc');
  const rawJsonBytes = docBytes.length + removedBytes;
  let expanded = rawJsonBytes;
  if (expanded > limits.maxExpandedBytes) throw Error('Документ превышает лимит памяти устройства');
  const rawAssetRefs = refs.length, deduplicatedAssets = refs.length - binaryEntries.size;
  const packedFonts = [], slots = new Set();
  if (selection.selected.length > limits.maxFonts) throw Error('Слишком много шрифтов');
  for (const { data, ...font } of selection.selected) {
    const { bytes, prefix, mime, ext } = parseDataUrl(data, limits.maxFontBytes, true);
    validateFont(font, bytes, ext);
    const slot = JSON.stringify([font.family.toLowerCase(), font.weight, font.style]);
    if (slots.has(slot)) throw Error('Повторное начертание шрифта');
    slots.add(slot);
    expanded += data.length - prefix.length;
    if (expanded > limits.maxExpandedBytes) throw Error('Документ и шрифты превышают лимит памяти устройства');
    const hash = sha256Hex(bytes), path = 'fonts/' + hash + '.' + ext;
    if (!binaryEntries.has(path)) {
      binaryEntries.set(path, bytes);
      fontBytes += bytes.length;
    }
    packedFonts.push({ ...font, fontRef: path, fontSha256: hash, fontPrefix: prefix, fontMime: mime });
  }

  const dependenciesObj = {
    schemaVersion: 1,
    assets: assetMeta,
    fonts: packedFonts,
    listMarkers: markers,
    shapeCatalogEntries: shapes,
    projectContext: project ? { id: project.id || null, name: String(project.name || '') } : null,
  };
  checkStructure(dependenciesObj);
  const depsBytes = encoder.encode(JSON.stringify(dependenciesObj));
  if (depsBytes.length > limits.maxDependenciesBytes) throw Error('dependencies.json превышает лимит .kartodoc');

  let previewPath = null;
  if (preview?.bytes instanceof Uint8Array && preview.bytes.length > 0) {
    const ext = preview.ext;
    validateImage(preview.bytes, ext, true);
    previewPath = `preview.${ext}`;
    if (preview.bytes.length > limits.maxPreviewBytes) throw Error('preview превышает лимит .kartodoc');
    binaryEntries.set(previewPath, preview.bytes);
  }

  const orderedEntries = new Map();
  orderedEntries.set('document.json', docBytes);
  orderedEntries.set('dependencies.json', depsBytes);
  for (const path of [...binaryEntries.keys()].sort()) {
    orderedEntries.set(path, binaryEntries.get(path));
  }

  const files = [];
  for (const [path, entryBytes] of orderedEntries) {
    files.push({ path, bytes: entryBytes.length, sha256: sha256Hex(entryBytes) });
  }

  const packedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  const slideCount = Array.isArray(doc.slides) && doc.slides.length ? doc.slides.length : 1;
  const merged = normalizeMergedRevisionIds(mergedRevisionIds, String(revisionId), parentRevisionId ? String(parentRevisionId) : null);
  const restoredFrom = restoredFromRevisionId ? String(restoredFromRevisionId) : '';
  if (restoredFrom && restoredFrom === String(revisionId)) throw Error('Некорректная ссылка на восстановленную ревизию');
  const manifest = {
    format: PACKAGE_FORMAT,
    formatVersion: 1,
    minReaderVersion: 1,
    packageId: String(packageId),
    docId: doc.id,
    projectId: doc.projectId || '',
    docType: doc.type === 'template' ? 'template' : 'card',
    title: String(doc.title || ''),
    width: doc.width,
    height: doc.height,
    slideCount,
    revisionId: String(revisionId),
    parentRevisionId: parentRevisionId ? String(parentRevisionId) : null,
    ...(merged.length && { mergedRevisionIds: merged }),
    ...(restoredFrom && { restoredFromRevisionId: restoredFrom }),
    createdAt: Number(doc.createdAt || 0),
    updatedAt: Number(doc.updatedAt || 0),
    packedAt,
    appVersion: String(appVersion),
    requiredFeatures: variants ? ['asset-variants'] : [],
    assetCount: Object.keys(assetMeta).length,
    fontCount: packedFonts.length,
    previewPath,
    files,
  };
  checkMetadata(manifest, doc, dependenciesObj);
  if (!manifest.revisionId || !manifest.packageId) throw Error('Нет ID пакета или ревизии');
  const manifestBytes = encoder.encode(JSON.stringify(manifest));
  if (manifestBytes.length > limits.maxManifestBytes) throw Error('manifest.json превышает лимит .kartodoc');

  const finalEntries = new Map([['manifest.json', manifestBytes], ...orderedEntries]);
  if (finalEntries.size > limits.maxEntries || [...finalEntries].reduce((n, [p, b]) => n + 76 + 2*p.length + b.length, 22) > limits.maxArchiveBytes)
    throw Error('Пакет .kartodoc превышает лимит устройства');
  const bytes = writeZip(finalEntries, { payloadBytes: limits.maxArchiveBytes, archiveBytes: limits.maxArchiveBytes });
  const packageSha = sha256Hex(bytes);

  return {
    bytes, warnings,
    sha256: packageSha,
    manifest,
    filename: nativeFilename(doc.title),
    stats: {
      rawJsonBytes,
      packageBytes: bytes.length,
      documentJsonBytes: docBytes.length,
      dependenciesJsonBytes: depsBytes.length,
      assetCount: Object.keys(assetMeta).length,
      assetBytes,
      fontCount: packedFonts.length,
      fontBytes,
      rawAssetRefs,
      deduplicatedAssets,
      savedBytes: savedBytes - assetBytes,
    },
  };
}

function validateManifestObject(m, entries) {
  if (!isObject(m) || m.format !== PACKAGE_FORMAT || m.formatVersion !== 1 || m.minReaderVersion !== 1) {
    throw Error('Неподдерживаемая версия формата .kartodoc');
  }
  if (!Array.isArray(m.requiredFeatures) || m.requiredFeatures.length > 1 || m.requiredFeatures.some(feature => feature !== 'asset-variants')) {
    throw Error('Пакет .kartodoc требует неподдерживаемые возможности');
  }
  if (typeof m.docId !== 'string' || !m.docId || typeof m.revisionId !== 'string' || !m.revisionId || typeof m.packageId !== 'string' || !m.packageId) {
    throw Error('Отсутствуют обязательные идентификаторы в manifest.json');
  }
  if (!['card', 'template'].includes(m.docType)) throw Error('Неизвестный тип документа в manifest.json');
  if (!Array.isArray(m.files)) throw Error('Отсутствует список файлов в manifest.json');
  const expectedCount = entries.size - 1;
  if (m.files.length !== expectedCount || new Set(m.files.map(f => f?.path)).size !== expectedCount) {
    throw Error('Состав manifest.json не совпадает с содержимым архива .kartodoc');
  }
  for (const f of m.files) {
    if (!isObject(f) || typeof f.path !== 'string' || f.path === 'manifest.json' || !Number.isSafeInteger(f.bytes) || f.bytes <= 0 || !/^[a-f0-9]{64}$/.test(f.sha256)) {
      throw Error(`Некорректная запись файла в manifest.json: ${f?.path}`);
    }
    const entry = entries.get(f.path);
    if (!entry || entry.bytes.length !== f.bytes) {
      throw Error(`Размер файла не совпадает с manifest.json: ${f.path}`);
    }
  }
}

function readJson(entries, name) {
  const bytes = entries.get(name).bytes;
  // Bound allocation before JSON.parse, even for millions of nested empty arrays.
  let quoted = false, depth = 0, tokens = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (quoted && byte === 92) { i++; continue; }
    if (byte === 34) quoted = !quoted;
    if (quoted) continue;
    if (byte === 91 || byte === 123) { depth++; tokens++; }
    if (byte === 93 || byte === 125) depth--;
    if (byte === 44) tokens++;
    if (depth > 65 || tokens > 800000) throw Error('Слишком сложная структура ' + name);
  }
  let value;
  try { value = JSON.parse(decoder.decode(bytes)); }
  catch { throw Error('Повреждён ' + name); }
  checkStructure(value);
  return value;
}

function checkMetadata(m, doc, deps) {
  if (m.mergedRevisionIds !== undefined) {
    if (!Array.isArray(m.mergedRevisionIds) || !m.mergedRevisionIds.length)
      throw Error('Некорректный список объединённых ревизий');
    normalizeMergedRevisionIds(m.mergedRevisionIds, m.revisionId, m.parentRevisionId);
  }
  if (m.restoredFromRevisionId !== undefined) {
    if (typeof m.restoredFromRevisionId !== 'string' || !m.restoredFromRevisionId || m.restoredFromRevisionId === m.revisionId)
      throw Error('Некорректная ссылка на восстановленную ревизию');
  }
  if (m.docId !== doc.id || m.projectId !== (doc.projectId || '') || m.docType !== doc.type ||
      m.title !== (doc.title || '') || m.width !== doc.width || m.height !== doc.height ||
      m.slideCount !== (doc.slides?.length || 1) || m.createdAt !== Number(doc.createdAt || 0) ||
      m.updatedAt !== Number(doc.updatedAt || 0) || !Number.isFinite(m.createdAt) || !Number.isFinite(m.updatedAt) ||
      (m.parentRevisionId !== null && (!m.parentRevisionId || typeof m.parentRevisionId !== 'string' || m.parentRevisionId === m.revisionId)) ||
      !isObject(deps) || deps.schemaVersion !== 1 || !isObject(deps.assets) || !Array.isArray(deps.fonts) ||
      !Array.isArray(deps.listMarkers) || !Array.isArray(deps.shapeCatalogEntries) ||
      m.assetCount !== Object.keys(deps.assets).length || m.fontCount !== deps.fonts.length)
    throw Error('Не совпадают метаданные документа и зависимостей');
}

export async function readDocumentFile(file, limits = DEFAULT_LIMITS, verifyImage) {
  if (!file?.size || file.size > limits.maxArchiveBytes)
    throw Error('Пустой файл или превышен лимит ' + Math.floor(limits.maxArchiveBytes / 1048576) + ' МиБ');
  return unpackDocumentPackage(new Uint8Array(await file.arrayBuffer()), { limits, verifyImage });
}

// Pure decode. No ID allocation, FontFace registration, image loads or storage access.
export async function unpackDocumentPackage(bytes, { limits = DEFAULT_LIMITS, verifyImage } = {}) {
  const entries = inspectDocumentContainer(bytes, limits);
  for (const entry of entries.values()) {
    if (crc32(entry.bytes) !== entry.crc) throw Error('CRC-32 не совпадает: ' + entry.path);
  }
  const manifest = readJson(entries, 'manifest.json');
  validateManifestObject(manifest, entries);
  const binaries = new Set();
  for (const { path, sha256 } of manifest.files) {
    const entry = entries.get(path);
    if (sha256Hex(entry.bytes) !== sha256 ||
        (['asset','font'].includes(entry.kind) && path.split('/')[1].split('.')[0] !== sha256))
      throw Error('SHA-256 не совпадает: ' + path);
    if (entry.kind !== 'document' && entry.kind !== 'dependencies') binaries.add(path);
  }
  const doc = readJson(entries, 'document.json'), deps = readJson(entries, 'dependencies.json');
  const { refs, vectors, markers, warnings } = inspectModel(doc);
  checkMetadata(manifest, doc, deps);
  if (deps.fonts.length > limits.maxFonts || deps.shapeCatalogEntries.length > 1500 ||
      new Set(deps.listMarkers).size !== deps.listMarkers.length || deps.listMarkers.some(marker => !markers.includes(marker)) ||
      deps.shapeCatalogEntries.some(item => !vectors.has(item?.shape?.id))) throw Error('Недопустимые зависимости документа');
  checkVectors(doc,deps.shapeCatalogEntries);
  shapeSections(deps.shapeCatalogEntries);
  let expanded = entries.get('document.json').bytes.length;
  function reserve(length) {
    expanded += length;
    if (expanded > limits.maxExpandedBytes) throw Error('Восстановленные данные превышают лимит памяти устройства');
  }
  const assets = new Map(), urls = new Map();
  for (const [hash, meta] of Object.entries(deps.assets)) {
    const entry = entries.get(meta?.path);
    const { mime, ext } = checkPrefix(meta?.prefix);
    if (!entry || meta.mime !== mime || meta.path !== 'assets/' + hash + '.' + ext || meta.bytes !== entry.bytes.length ||
        !binaries.delete(meta.path)) throw Error('Повреждена запись ресурса .kartodoc');
    const actual = validateImage(entry.bytes, ext);
    entry.codec = actual;
    const ref = ASSET_REF_PREFIX + hash;
    assets.set(ref, { entry, prefix: meta.prefix, trim: 0 });
    if (meta.variants != null) {
      if (!manifest.requiredFeatures.includes('asset-variants') || !Array.isArray(meta.variants) || !meta.variants.length)
        throw Error('Некорректные варианты ресурса');
      const seen = new Set([meta.prefix + '0']);
      for (const [index, { prefix, trim }] of meta.variants.entries()) {
        const variant = checkPrefix(prefix);
        if (![actual, 'bin'].includes(variant.ext) || ![0,1,2].includes(trim) || trim > (3 - entry.bytes.length % 3) % 3 ||
            seen.has(prefix + trim)) throw Error('Некорректный вариант Data URL');
        seen.add(prefix + trim);
        assets.set(ref + '#' + (index + 1), { entry, prefix, trim });
      }
    }
  }
  const used = new Set();
  for (const [owner,key] of refs) {
    const ref = owner[key], asset = assets.get(ref);
    if (!asset) throw Error('Отсутствует ресурс .kartodoc или обнаружена внешняя ссылка');
    const { entry, prefix, trim } = asset;
    used.add(entry.path);
    reserve(prefix.length + 4 * Math.ceil(entry.bytes.length / 3) - trim - ref.length);
    if (!urls.has(ref)) {
      const data = bytesToBase64(entry.bytes);
      urls.set(ref, prefix + data.slice(0, data.length - trim));
    }
    owner[key] = urls.get(ref);
  }
  if (used.size !== manifest.assetCount || [...assets.keys()].some(key => key.includes('#') && !urls.has(key)))
    throw Error('Невостребованный ресурс .kartodoc');

  const fonts = [], slots = new Set();
  for (const { fontRef, fontSha256, fontMime, fontPrefix, ...font } of deps.fonts) {
    if (!isObject(font) || typeof fontRef !== 'string' || typeof fontSha256 !== 'string') throw Error('Некорректная запись шрифта');
    const entry = entries.get(fontRef);
    const { mime, ext } = checkPrefix(fontPrefix, true);
    if (!entry || mime !== fontMime || fontRef !== 'fonts/' + fontSha256 + '.' + ext || Object.hasOwn(font, 'data'))
      throw Error('Отсутствует или повреждён файл шрифта');
    validateFont(font, entry.bytes, ext);
    const slot = JSON.stringify([(font.family || font.name).toLowerCase(), Number(font.weight || 400), font.style || 'normal']);
    if (slots.has(slot)) throw Error('Повторное начертание шрифта');
    slots.add(slot);
    binaries.delete(fontRef);
    reserve(4 * Math.ceil(entry.bytes.length / 3));
    fonts.push({ ...font, data: fontPrefix + bytesToBase64(entry.bytes) });
  }
  // C0 included unused weights from referenced families. Keep them available
  // to the decoder, but never install them as side effects of local import.
  const selected = selectArchiveFonts(fonts, [doc], 'needed');
  warnings.push(...selected.warnings);
  let preview = null;
  if (manifest.previewPath !== null) {
    const entry = entries.get(manifest.previewPath);
    if (entry?.kind !== 'preview' || !binaries.delete(entry.path)) throw Error('Повреждена ссылка на миниатюру');
    validateImage(entry.bytes, entry.path.split('.')[1], true);
    preview = { path: entry.path, bytes: entry.bytes.slice() };
  }
  if (binaries.size) throw Error('Незаявленные файлы в пакете .kartodoc');
  const packageSha256 = sha256Hex(bytes);
  if (verifyImage) {
    // All checks above have succeeded. Decode one embedded file at a time,
    // with an explicit raster MIME, without dereferencing any document URL.
    for (const path of used) {
      const entry = entries.get(path);
      const ext = entry.codec;
      await verifyImage(entry.bytes, 'image/' + (ext === 'jpg' ? 'jpeg' : ext));
    }
  }
  return { doc, dependencies: { ...deps, fonts }, manifest, warnings, fontWarnings: selected.warnings, preview, packageSha256 };
}
