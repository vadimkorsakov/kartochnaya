import { analyzeProject } from '../../src/model/project-integrity.mjs';
import { remapDocumentGraph } from '../../src/model/canvas-graph.mjs';
import { isBuiltinListMarker, validateListMarker } from '../../src/model/list-presets.mjs';

export const PACKAGE_FORMAT = 'kartochnaya-document-v1';
export const PACKAGE_EXTENSION = '.kartodoc';
export const PACKAGE_MIME = 'application/vnd.kartochnaya.document+zip';
export const ASSET_REF_PREFIX = 'kartodoc-asset://';

export const DEFAULT_LIMITS = Object.freeze({
  maxArchiveBytes: 128 * 1024 * 1024,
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
const DOS_EPOCH = 0x0021;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export async function sha256Hex(bytes) {
  if (!globalThis.crypto?.subtle) throw Error('SHA-256 недоступен в этом окружении');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const clone = value => JSON.parse(JSON.stringify(value));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const MIME_TO_EXT = new Map([
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/svg+xml', 'svg'],
  ['font/woff2', 'woff2'],
  ['font/woff', 'woff'],
  ['font/ttf', 'ttf'],
  ['font/otf', 'otf'],
  ['application/font-woff2', 'woff2'],
  ['application/font-woff', 'woff'],
  ['application/x-font-ttf', 'ttf'],
  ['application/x-font-opentype', 'otf'],
  ['application/octet-stream', 'bin'],
]);

function parseDataUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('data:')) return null;
  const comma = value.indexOf(',');
  if (comma === -1) return null;
  const header = value.slice(5, comma);
  if (!/;base64$/i.test(header)) return null;
  const mime = header.slice(0, -7).split(';')[0].trim().toLowerCase() || 'application/octet-stream';
  const base64 = value.slice(comma + 1);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return null;
  const prefix = value.slice(0, comma + 1);
  const bytes = base64ToBytes(base64);
  return { mime, prefix, bytes, ext: MIME_TO_EXT.get(mime) || 'bin' };
}

function base64ToBytes(base64) {
  if (typeof Buffer === 'function') return new Uint8Array(Buffer.from(base64, 'base64'));
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes) {
  if (typeof Buffer === 'function') return Buffer.from(bytes).toString('base64');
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

function normalizeFontKey(family, weight, style) {
  return `${String(family || '').trim().toLowerCase()}|${String(weight || '400').trim()}|${String(style || 'normal').trim().toLowerCase()}`;
}

export function collectDocumentDependencies(doc, { fonts = [], listMarkers = [], shapeCatalog = [] } = {}) {
  const fontKeys = new Set();
  const fontFamilies = new Set();
  const markersUsed = new Set();
  const vectorIds = new Set();
  const assetUrls = new Set();

  for (const canvas of canvasesOf(doc)) {
    for (const layer of canvas?.elements || []) {
      if (!layer || typeof layer !== 'object') continue;
      for (const field of ['imageSrc', 'rasterSrc', 'layerMaskSrc']) {
        if (typeof layer[field] === 'string' && layer[field].startsWith('data:')) assetUrls.add(layer[field]);
      }
      for (const fx of layer.effects || []) {
        if (typeof fx?.maskSrc === 'string' && fx.maskSrc.startsWith('data:')) assetUrls.add(fx.maskSrc);
      }
      if (layer.vectorId) vectorIds.add(layer.vectorId);
      if (layer.type === 'text') {
        if (layer.fontFamily) {
          fontFamilies.add(String(layer.fontFamily).trim().toLowerCase());
          fontKeys.add(normalizeFontKey(layer.fontFamily, layer.fontWeight, layer.fontStyle));
        }
        for (const run of layer.textRuns || []) {
          const st = run?.style;
          if (st?.fontFamily) {
            fontFamilies.add(String(st.fontFamily).trim().toLowerCase());
            fontKeys.add(normalizeFontKey(st.fontFamily, st.fontWeight ?? layer.fontWeight, st.fontStyle ?? layer.fontStyle));
          }
        }
        if (layer.listMarker) markersUsed.add(layer.listMarker);
        for (const p of layer.paragraphRuns || []) {
          if (p?.listMarker) markersUsed.add(p.listMarker);
        }
      }
    }
  }

  const matchedFonts = [];
  for (const font of fonts || []) {
    if (!font || typeof font !== 'object') continue;
    const key = normalizeFontKey(font.family, font.weight, font.style);
    const fam = String(font.family || '').trim().toLowerCase();
    if (fontKeys.has(key) || fontFamilies.has(fam)) matchedFonts.push(clone(font));
  }

  const personalMarkerSet = new Set(
    (listMarkers || []).filter(m => validateListMarker(m) && !isBuiltinListMarker(m))
  );
  const matchedMarkers = [...markersUsed].filter(m => personalMarkerSet.has(m) || (validateListMarker(m) && !isBuiltinListMarker(m)));

  const matchedShapes = [];
  for (const section of shapeCatalog || []) {
    for (const shape of section?.shapes || []) {
      if (shape?.id && vectorIds.has(shape.id)) matchedShapes.push({ sectionName: section.name || '', shape: clone(shape) });
    }
  }

  return {
    assetUrls: [...assetUrls],
    fonts: matchedFonts,
    listMarkers: [...new Set(matchedMarkers)],
    shapeCatalogEntries: matchedShapes,
  };
}

function classifyPackagePath(path) {
  if (path === 'manifest.json') return 'manifest';
  if (path === 'document.json') return 'document';
  if (path === 'dependencies.json') return 'dependencies';
  if (/^assets\/[a-f0-9]{64}\.(?:png|webp|jpg|gif|svg|bin)$/.test(path)) return 'asset';
  if (/^fonts\/[a-f0-9]{64}\.(?:woff2|woff|ttf|otf|bin)$/.test(path)) return 'font';
  if (/^preview\.(?:png|webp|jpg)$/.test(path)) return 'preview';
  throw Error(`Недопустимый путь в пакете .kartodoc: ${path}`);
}

function writeStoreZip(entries, limits) {
  let localBytes = 0;
  let centralBytes = 0;
  if (entries.size > limits.maxEntries) throw Error('Превышено число записей в пакете .kartodoc');
  for (const [path, bytes] of entries) {
    localBytes += LOCAL_SIZE + path.length + bytes.length;
    centralBytes += CENTRAL_SIZE + path.length;
  }
  const totalBytes = localBytes + centralBytes + END_SIZE;
  if (totalBytes > limits.maxArchiveBytes) throw Error('Размер пакета .kartodoc превышает допустимый предел');
  const output = new Uint8Array(totalBytes);
  const view = new DataView(output.buffer);
  const u16 = (at, value) => view.setUint16(at, value, true);
  const u32 = (at, value) => view.setUint32(at, value, true);
  let local = 0;
  let central = localBytes;
  for (const [path, bytes] of entries) {
    const crc = crc32(bytes);
    u32(local, LOCAL_SIG);
    u16(local + 4, 20);
    u16(local + 6, UTF8_FLAG);
    u16(local + 12, DOS_EPOCH);
    u32(local + 14, crc);
    u32(local + 18, bytes.length);
    u32(local + 22, bytes.length);
    u16(local + 26, path.length);

    u32(central, CENTRAL_SIG);
    u16(central + 4, 20);
    u16(central + 6, 20);
    u16(central + 8, UTF8_FLAG);
    u16(central + 14, DOS_EPOCH);
    u32(central + 16, crc);
    u32(central + 20, bytes.length);
    u32(central + 24, bytes.length);
    u16(central + 28, path.length);
    u32(central + 42, local);

    for (let i = 0; i < path.length; i++) {
      output[local + LOCAL_SIZE + i] = output[central + CENTRAL_SIZE + i] = path.charCodeAt(i);
    }
    output.set(bytes, local + LOCAL_SIZE + path.length);
    local += LOCAL_SIZE + path.length + bytes.length;
    central += CENTRAL_SIZE + path.length;
  }
  u32(central, END_SIG);
  u16(central + 8, entries.size);
  u16(central + 10, entries.size);
  u32(central + 12, centralBytes);
  u32(central + 16, localBytes);
  return output;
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
    if (![0, 3].includes(host) || (unixMode && (unixMode & 0xf000) !== 0x8000)) {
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
    if (u32(offset + 14) !== crc || u32(offset + 18) !== packed || u32(offset + 22) !== expanded) {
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

export async function packDocumentPackage({
  doc,
  project = null,
  fonts = [],
  listMarkers = [],
  shapeCatalog = [],
  preview = null,
  revisionId = globalThis.crypto?.randomUUID?.() || `rev-${Date.now()}`,
  parentRevisionId = null,
  packageId = globalThis.crypto?.randomUUID?.() || `pkg-${Date.now()}`,
  now = new Date(),
  appVersion = '0.45',
  limits = DEFAULT_LIMITS,
} = {}) {
  if (!isObject(doc) || typeof doc.id !== 'string' || !doc.id) throw Error('Некорректный документ для упаковки .kartodoc');
  const validationProject = project && isObject(project)
    ? { ...project, id: doc.projectId || project.id }
    : { id: doc.projectId || 'standalone-project', resourceFolders: [], resources: [] };
  const integrity = analyzeProject(validationProject, [doc]);
  if (integrity.errors.length) {
    throw Error(`Документ не прошёл проверку целостности: ${integrity.errors[0].code} (${integrity.errors[0].path})`);
  }

  const rawJsonBytes = encoder.encode(JSON.stringify(doc)).length;
  const cloned = clone(doc);
  const deps = collectDocumentDependencies(cloned, { fonts, listMarkers, shapeCatalog });

  const binaryEntries = new Map();
  const assetMeta = {};
  let assetBytes = 0;
  let deduplicatedAssets = 0;
  let rawAssetRefs = 0;

  async function externalizeDataUrl(url) {
    const parsed = parseDataUrl(url);
    if (!parsed) return url;
    rawAssetRefs++;
    const hash = await sha256Hex(parsed.bytes);
    const path = `assets/${hash}.${parsed.ext}`;
    if (binaryEntries.has(path)) {
      deduplicatedAssets++;
    } else {
      if (parsed.bytes.length > limits.maxAssetBytes) throw Error(`Ресурс превышает лимит .kartodoc: ${parsed.bytes.length}`);
      binaryEntries.set(path, parsed.bytes);
      assetBytes += parsed.bytes.length;
      assetMeta[hash] = { path, mime: parsed.mime, prefix: parsed.prefix, bytes: parsed.bytes.length };
    }
    return ASSET_REF_PREFIX + hash;
  }

  for (const canvas of canvasesOf(cloned)) {
    for (const layer of canvas?.elements || []) {
      if (!layer || typeof layer !== 'object') continue;
      for (const field of ['imageSrc', 'rasterSrc', 'layerMaskSrc']) {
        if (typeof layer[field] === 'string' && layer[field].startsWith('data:')) {
          layer[field] = await externalizeDataUrl(layer[field]);
        }
      }
      for (const fx of layer.effects || []) {
        if (typeof fx?.maskSrc === 'string' && fx.maskSrc.startsWith('data:')) {
          fx.maskSrc = await externalizeDataUrl(fx.maskSrc);
        }
      }
    }
  }

  const packedFonts = [];
  let fontBytes = 0;
  for (const font of deps.fonts) {
    const parsed = parseDataUrl(font.data);
    if (!parsed) {
      packedFonts.push(font);
      continue;
    }
    const hash = await sha256Hex(parsed.bytes);
    const path = `fonts/${hash}.${parsed.ext}`;
    if (!binaryEntries.has(path)) {
      if (parsed.bytes.length > limits.maxFontBytes) throw Error(`Шрифт превышает лимит .kartodoc: ${font.family}`);
      binaryEntries.set(path, parsed.bytes);
      fontBytes += parsed.bytes.length;
    }
    const rest = clone(font);
    delete rest.data;
    packedFonts.push({ ...rest, fontRef: path, fontSha256: hash, fontPrefix: parsed.prefix, fontMime: parsed.mime });
  }

  const docBytes = encoder.encode(JSON.stringify(cloned));
  if (docBytes.length > limits.maxDocumentJsonBytes) throw Error('document.json превышает лимит .kartodoc');

  const dependenciesObj = {
    schemaVersion: 1,
    assets: assetMeta,
    fonts: packedFonts,
    listMarkers: deps.listMarkers,
    shapeCatalogEntries: deps.shapeCatalogEntries,
    projectContext: project ? { id: project.id || null, name: String(project.name || '') } : null,
  };
  const depsBytes = encoder.encode(JSON.stringify(dependenciesObj));
  if (depsBytes.length > limits.maxDependenciesBytes) throw Error('dependencies.json превышает лимит .kartodoc');

  let previewPath = null;
  if (preview?.bytes instanceof Uint8Array && preview.bytes.length > 0) {
    const ext = preview.ext === 'webp' ? 'webp' : preview.ext === 'jpg' ? 'jpg' : 'png';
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
    files.push({ path, bytes: entryBytes.length, sha256: await sha256Hex(entryBytes) });
  }

  const packedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  const slideCount = Array.isArray(doc.slides) && doc.slides.length ? doc.slides.length : 1;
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
    createdAt: Number(doc.createdAt || 0),
    updatedAt: Number(doc.updatedAt || 0),
    packedAt,
    appVersion: String(appVersion),
    requiredFeatures: [],
    assetCount: Object.keys(assetMeta).length,
    fontCount: packedFonts.length,
    previewPath,
    files,
  };
  const manifestBytes = encoder.encode(JSON.stringify(manifest));
  if (manifestBytes.length > limits.maxManifestBytes) throw Error('manifest.json превышает лимит .kartodoc');

  const finalEntries = new Map([['manifest.json', manifestBytes], ...orderedEntries]);
  const bytes = writeStoreZip(finalEntries, limits);
  const packageSha = await sha256Hex(bytes);

  return {
    bytes,
    sha256: packageSha,
    manifest,
    filename: `${doc.id}__${revisionId}${PACKAGE_EXTENSION}`,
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
    },
  };
}

function validateManifestObject(m, entries) {
  if (!isObject(m) || m.format !== PACKAGE_FORMAT || m.formatVersion !== 1 || m.minReaderVersion !== 1) {
    throw Error('Неподдерживаемая версия формата .kartodoc');
  }
  if (!Array.isArray(m.requiredFeatures) || m.requiredFeatures.length > 0) {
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

export async function unpackDocumentPackage(bytes, { limits = DEFAULT_LIMITS, remapIds = false, generateId = null, targetProjectId = null } = {}) {
  const entries = inspectDocumentContainer(bytes, limits);
  for (const entry of entries.values()) {
    if (crc32(entry.bytes) !== entry.crc) throw Error(`CRC-32 не совпадает: ${entry.path}`);
  }
  let manifest;
  try { manifest = JSON.parse(decoder.decode(entries.get('manifest.json').bytes)); }
  catch { throw Error('Повреждён manifest.json в пакете .kartodoc'); }
  validateManifestObject(manifest, entries);

  for (const f of manifest.files) {
    const entry = entries.get(f.path);
    if (await sha256Hex(entry.bytes) !== f.sha256) throw Error(`SHA-256 не совпадает: ${f.path}`);
  }

  let doc;
  let dependencies;
  try { doc = JSON.parse(decoder.decode(entries.get('document.json').bytes)); }
  catch { throw Error('Повреждён document.json в пакете .kartodoc'); }
  try { dependencies = JSON.parse(decoder.decode(entries.get('dependencies.json').bytes)); }
  catch { throw Error('Повреждён dependencies.json в пакете .kartodoc'); }

  if (!isObject(doc) || !isObject(dependencies) || !isObject(dependencies.assets)) {
    throw Error('Некорректная структура JSON в пакете .kartodoc');
  }

  const assetCache = new Map();
  function resolveAssetRef(value) {
    if (typeof value !== 'string' || !value.startsWith(ASSET_REF_PREFIX)) return value;
    const hash = value.slice(ASSET_REF_PREFIX.length);
    if (assetCache.has(hash)) return assetCache.get(hash);
    const meta = dependencies.assets[hash];
    if (!meta || typeof meta.path !== 'string' || !entries.has(meta.path)) {
      throw Error(`Отсутствует ресурс пакета .kartodoc: ${hash}`);
    }
    const entry = entries.get(meta.path);
    const prefix = typeof meta.prefix === 'string' && meta.prefix.startsWith('data:') ? meta.prefix : `data:${meta.mime || 'application/octet-stream'};base64,`;
    const url = prefix + bytesToBase64(entry.bytes);
    assetCache.set(hash, url);
    return url;
  }

  for (const canvas of canvasesOf(doc)) {
    for (const layer of canvas?.elements || []) {
      if (!layer || typeof layer !== 'object') continue;
      for (const field of ['imageSrc', 'rasterSrc', 'layerMaskSrc']) {
        if (typeof layer[field] === 'string' && layer[field].startsWith(ASSET_REF_PREFIX)) {
          layer[field] = resolveAssetRef(layer[field]);
        }
      }
      for (const fx of layer.effects || []) {
        if (typeof fx?.maskSrc === 'string' && fx.maskSrc.startsWith(ASSET_REF_PREFIX)) {
          fx.maskSrc = resolveAssetRef(fx.maskSrc);
        }
      }
    }
  }

  const restoredFonts = [];
  for (const font of dependencies.fonts || []) {
    if (!isObject(font)) continue;
    if (typeof font.fontRef === 'string') {
      const entry = entries.get(font.fontRef);
      if (!entry) throw Error(`Отсутствует файл шрифта в .kartodoc: ${font.fontRef}`);
      const copyFont = clone(font);
      const prefix = typeof copyFont.fontPrefix === 'string' && copyFont.fontPrefix.startsWith('data:') ? copyFont.fontPrefix : `data:${copyFont.fontMime || 'application/octet-stream'};base64,`;
      copyFont.data = prefix + bytesToBase64(entry.bytes);
      delete copyFont.fontRef;
      delete copyFont.fontSha256;
      delete copyFont.fontPrefix;
      delete copyFont.fontMime;
      restoredFonts.push(copyFont);
    } else {
      restoredFonts.push(clone(font));
    }
  }

  const validationProject = { id: doc.projectId || 'standalone-project', resourceFolders: [], resources: [] };
  const integrity = analyzeProject(validationProject, [doc]);
  if (integrity.errors.length) {
    throw Error(`Восстановленный документ повреждён: ${integrity.errors[0].code} (${integrity.errors[0].path})`);
  }

  let resultDoc = doc;
  if (remapIds) {
    if (typeof generateId !== 'function') throw Error('Для переназначения ID требуется generateId');
    resultDoc = remapDocumentGraph(doc, generateId);
    if (targetProjectId !== null) resultDoc.projectId = targetProjectId;
  } else if (targetProjectId !== null) {
    resultDoc.projectId = targetProjectId;
  }

  const previewEntry = manifest.previewPath ? entries.get(manifest.previewPath) : null;
  return {
    doc: resultDoc,
    dependencies: {
      fonts: restoredFonts,
      listMarkers: Array.isArray(dependencies.listMarkers) ? dependencies.listMarkers : [],
      shapeCatalogEntries: Array.isArray(dependencies.shapeCatalogEntries) ? dependencies.shapeCatalogEntries : [],
      projectContext: dependencies.projectContext || null,
    },
    preview: previewEntry ? { path: manifest.previewPath, bytes: new Uint8Array(previewEntry.bytes) } : null,
    manifest,
    warnings: integrity.warnings,
    packageSha256: await sha256Hex(bytes),
  };
}
