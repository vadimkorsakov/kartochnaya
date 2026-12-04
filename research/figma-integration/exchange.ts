import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export const FORMAT = 'kartochnaya-figma-f0';
export const VERSION = '0.1';
export const LIMITS = {
  jsonBytes: 32 * 1024 * 1024, imageBytes: 8 * 1024 * 1024,
  assetsBytes: 18 * 1024 * 1024, assets: 128, documents: 10, slides: 40,
  nodes: 3000, depth: 24, text: 64_000, runs: 8000, meta: 8192,
};

export type Matrix = [[number, number, number], [number, number, number]];
export type Solid = { color: string; opacity: number };
export type Raster = { id: string; mime: 'image/png'; data: string };
export type Diagnostic = { code: string; node?: string; detail?: string };
export type Font = { family: string; style: string };
export type Run = {
  start: number; end: number; font: Font; size: number; fill?: Solid;
  letterSpacing: number; lineHeight: number | 'auto'; decoration: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH';
  textCase?: 'ORIGINAL' | 'UPPER' | 'LOWER';
};
export type Text = {
  value: string; base: Omit<Run, 'start' | 'end'>; runs: Run[];
  align: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED'; vertical: 'TOP' | 'CENTER' | 'BOTTOM';
};
export type Metadata = {
  origin: string;
  text?: string; paragraphRuns?: unknown[]; typography?: Record<string, unknown>; autoFontSize?: true;
  clipBase?: string; boundarySource?: string;
};
type Common = { id: string; name: string; visible: boolean; locked: boolean; meta?: Metadata };
export type Leaf = Common & {
  kind: 'rect' | 'ellipse' | 'text';
  w: number; h: number; transform: Matrix; opacity: number;
  corner?: number; fill?: Solid; stroke?: Solid & { width: number };
  image?: { id: string; mode: 'FILL' | 'FIT' | 'CROP'; transform?: Matrix };
  text?: Text;
};
export type Group = Common & { kind: 'group'; children: Node[] };
export type Node = Group | Leaf;
export type Slide = { id: string; name: string; width: number; height: number; background?: Solid; nodes: Node[] };
export type Document = { id: string; name: string; kind: 'card' | 'template'; slides: Slide[] };
export type Packet = {
  format: typeof FORMAT; version: typeof VERSION; producer: 'kartochnaya' | 'figma';
  documents: Document[]; assets: Raster[]; diagnostics: Diagnostic[];
};

export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value: Record<string, unknown>, key: string) => Object.hasOwnProperty.call(value, key);
const str = (v: unknown, length = 200) => typeof v === 'string' && v.length <= length;
const id = (v: unknown) => str(v, 200) && (v as string).length > 0;
const number = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const array = (v: unknown, max: number): v is unknown[] => Array.isArray(v) && v.length <= max;
const oneOf = (v: unknown, ...values: string[]) => typeof v === 'string' && values.includes(v);
const solid = (v: unknown) => record(v) && typeof v.color === 'string' && /^#[a-f0-9]{6}$/i.test(v.color) && number(v.opacity, 0, 1);
const determinant = (m: Matrix) => m[0][0] * m[1][1] - m[0][1] * m[1][0];
const matrix = (v: unknown): v is Matrix =>
  array(v, 2) && v.length === 2 && v.every(row => array(row, 3) && row.length === 3 && row.every(n => number(n, -100_000, 100_000))) &&
  Math.abs(determinant(v as Matrix)) >= 1e-8;

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const alphabetIndex = new Map(Array.from(alphabet, (value, index) => [value, index]));

export function encodeBytes(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const bits = bytes[i] << 16 | (bytes[i + 1] ?? 0) << 8 | (bytes[i + 2] ?? 0);
    chunk += alphabet[bits >>> 18] + alphabet[(bits >>> 12) & 63] +
      (i + 1 < bytes.length ? alphabet[(bits >>> 6) & 63] : '=') +
      (i + 2 < bytes.length ? alphabet[bits & 63] : '=');
    if (chunk.length >= 8192) { chunks.push(chunk); chunk = ''; }
  }
  return chunks.join('') + chunk;
}

export function decodeBytes(data: string): Uint8Array {
  if (!data.length || data.length % 4 !== 0 || data.length > 4 * Math.ceil(LIMITS.imageBytes / 3)) {
    throw new Error('Недопустимый размер Base64');
  }
  const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const length = data.length / 4 * 3 - pad;
  if (length > LIMITS.imageBytes) throw new Error('Превышен размер изображения');
  const bytes = new Uint8Array(length);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    const final = i + 4 === data.length;
    const a = alphabetIndex.get(data[i]), b = alphabetIndex.get(data[i + 1]);
    const c = final && pad === 2 ? 0 : alphabetIndex.get(data[i + 2]);
    const d = final && pad ? 0 : alphabetIndex.get(data[i + 3]);
    if (a === undefined || b === undefined || c === undefined || d === undefined ||
        (final && ((pad === 2 && (b & 15) !== 0) || (pad === 1 && (c & 3) !== 0)))) {
      throw new Error('Некорректный Base64');
    }
    bytes[j] = a << 2 | b >>> 4;
    if (j + 1 < length) bytes[j + 1] = b << 4 | c >>> 2;
    if (j + 2 < length) bytes[j + 2] = c << 6 | d;
  }
  return bytes;
}

export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 45 || bytes.length > LIMITS.imageBytes || !signature.every((n, i) => bytes[i] === n)) {
    throw new Error('Прототип принимает изображения PNG');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw new Error('Отсутствует заголовок PNG');
  const width = view.getUint32(16), height = view.getUint32(20);
  if (!number(width, 1, 4096) || !number(height, 1, 4096)) throw new Error('Недопустимые размеры PNG');
  return { width, height };
}

export function raster(bytes: Uint8Array): Raster {
  pngSize(bytes);
  return { id: bytesToHex(sha256(bytes)), mime: 'image/png', data: encodeBytes(bytes) };
}

function checkStyle(v: unknown) {
  return record(v) && record(v.font) && id(v.font.family) && id(v.font.style) &&
    number(v.size, 1, 4096) && (v.fill === undefined || solid(v.fill)) &&
    number(v.letterSpacing, -4096, 4096) && (v.lineHeight === 'auto' || number(v.lineHeight, 0.01, 50)) &&
    oneOf(v.decoration, 'NONE', 'UNDERLINE', 'STRIKETHROUGH') &&
    (v.textCase === undefined || oneOf(v.textCase, 'ORIGINAL', 'UPPER', 'LOWER'));
}

export function isUtf16Boundary(value: string, offset: number) {
  const a = value.charCodeAt(offset - 1), b = value.charCodeAt(offset);
  return !(a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff);
}

function checkText(v: unknown) {
  if (!record(v) || typeof v.value !== 'string' || v.value.length > LIMITS.text || !checkStyle(v.base) ||
      !array(v.runs, LIMITS.runs) || !oneOf(v.align, 'LEFT', 'CENTER', 'RIGHT', 'JUSTIFIED') ||
      !oneOf(v.vertical, 'TOP', 'CENTER', 'BOTTOM')) return false;
  const value = v.value;
  let previous = 0;
  return v.runs.every(run => {
    if (!record(run) || !checkStyle(run) || typeof run.start !== 'number' || typeof run.end !== 'number' ||
        !Number.isInteger(run.start) || !Number.isInteger(run.end) || run.start < previous ||
        run.end <= run.start || run.end > value.length ||
        !isUtf16Boundary(value, run.start) || !isUtf16Boundary(value, run.end)) return false;
    previous = run.end;
    return true;
  });
}

// Read only fields the adapters own. Metadata can be stripped or edited independently.
export function readMetadata(v: unknown): Metadata | undefined {
  if (!record(v) || typeof v.origin !== 'string' || !id(v.origin)) return undefined;
  try {
    if (JSON.stringify(v).length > LIMITS.meta) return undefined;
  } catch { return undefined; }
  const meta: Metadata = { origin: v.origin };
  if (typeof v.text === 'string') meta.text = v.text;
  if (array(v.paragraphRuns, 800)) meta.paragraphRuns = v.paragraphRuns;
  if (record(v.typography)) meta.typography = v.typography;
  if (v.autoFontSize === true) meta.autoFontSize = true;
  if (typeof v.clipBase === 'string' && id(v.clipBase)) meta.clipBase = v.clipBase;
  if (typeof v.boundarySource === 'string' && id(v.boundarySource)) meta.boundarySource = v.boundarySource;
  return meta;
}

export function validatePacket(value: unknown): { packet: Packet; bytes: Map<string, Uint8Array> } {
  if (!record(value) || value.format !== FORMAT || value.version !== VERSION ||
      !oneOf(value.producer, 'kartochnaya', 'figma') ||
      !array(value.documents, LIMITS.documents) || !value.documents.length ||
      !array(value.assets, LIMITS.assets) || !array(value.diagnostics, LIMITS.nodes * 4)) {
    throw new Error('Неподдерживаемый пакет обмена F0');
  }
  for (const warning of value.diagnostics) {
    if (!record(warning) || !id(warning.code) || (own(warning, 'node') && !id(warning.node)) ||
        (own(warning, 'detail') && !str(warning.detail, 500))) throw new Error('Некорректное предупреждение');
  }
  const bytes = new Map<string, Uint8Array>();
  let total = 0, nodes = 0, slides = 0;
  for (const a of value.assets) {
    if (!record(a) || typeof a.id !== 'string' || !/^[a-f0-9]{64}$/.test(a.id) ||
        bytes.has(a.id) || a.mime !== 'image/png' || typeof a.data !== 'string') throw new Error('Некорректный ресурс');
    const data = decodeBytes(a.data);
    total += data.length;
    if (total > LIMITS.assetsBytes) throw new Error('Превышен суммарный размер ресурсов');
    pngSize(data);
    if (a.id !== bytesToHex(sha256(data))) throw new Error('SHA-256 ресурса не совпадает');
    bytes.set(a.id, data);
  }
  const documentIds = new Set<unknown>();
  for (const doc of value.documents) {
    if (!record(doc) || !id(doc.id) || documentIds.has(doc.id) || !str(doc.name) ||
        !oneOf(doc.kind, 'card', 'template') || !array(doc.slides, LIMITS.slides) ||
        !doc.slides.length || doc.kind === 'template' && doc.slides.length !== 1) throw new Error('Некорректный документ');
    documentIds.add(doc.id);
    const slideIds = new Set<unknown>();
    for (const slide of doc.slides) {
      if (++slides > LIMITS.slides || !record(slide) || !id(slide.id) || slideIds.has(slide.id) || !str(slide.name) ||
          !number(slide.width, 1, 5000) || !number(slide.height, 1, 5000) ||
          (slide.background !== undefined && !solid(slide.background)) || !array(slide.nodes, LIMITS.nodes)) {
        throw new Error('Некорректный холст');
      }
      slideIds.add(slide.id);
      const ids = new Set<unknown>();
      const visit = (item: unknown, depth: number) => {
        if (++nodes > LIMITS.nodes || depth > LIMITS.depth || !record(item) || !id(item.id) || ids.has(item.id) ||
            !str(item.name) || typeof item.visible !== 'boolean' || typeof item.locked !== 'boolean') {
          throw new Error('Некорректный граф слоёв');
        }
        ids.add(item.id);
        if (item.kind === 'group') {
          if (!array(item.children, LIMITS.nodes)) throw new Error('Некорректная группа');
          item.children.forEach(child => visit(child, depth + 1));
          return;
        }
        if (!oneOf(item.kind, 'rect', 'ellipse', 'text') || !number(item.w, 0.01, 50_000) ||
            !number(item.h, 0.01, 50_000) || !matrix(item.transform) || !number(item.opacity, 0, 1) ||
            (item.corner !== undefined && !number(item.corner, 0, 50_000)) ||
            (item.fill !== undefined && !solid(item.fill)) ||
            (item.stroke !== undefined && (!record(item.stroke) || !solid(item.stroke) || !number(item.stroke.width, 0, 4096))) ||
            (item.kind === 'text' ? !checkText(item.text) : item.text !== undefined)) throw new Error('Некорректный слой ' + String(item.id));
        if (item.image !== undefined &&
            (item.kind === 'text' || !record(item.image) || typeof item.image.id !== 'string' || !bytes.has(item.image.id) ||
             !oneOf(item.image.mode, 'FILL', 'FIT', 'CROP') || (item.image.transform !== undefined && !matrix(item.image.transform)) ||
             (item.image.mode === 'CROP' && item.image.transform === undefined))) throw new Error('Некорректная ссылка на изображение');
      };
      slide.nodes.forEach(node => visit(node, 0));
    }
  }
  return { packet: value as Packet, bytes };
}

export const percent = (value: number) => Math.round(value * 100 * 1e6) / 1e6;
export const normalizedColor = (value: unknown, fallback = '#000000') => {
  if (typeof value !== 'string') return fallback;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(value)) return '#' + Array.from(value.slice(1), hex => hex + hex).join('').toLowerCase();
  return fallback;
};

export function multiply(a: Matrix, b: Matrix): Matrix {
  return [0, 1].map(row => [
    a[row][0] * b[0][0] + a[row][1] * b[1][0],
    a[row][0] * b[0][1] + a[row][1] * b[1][1],
    a[row][0] * b[0][2] + a[row][1] * b[1][2] + a[row][2],
  ]) as Matrix;
}

export function inverse(m: Matrix): Matrix {
  const [[a, b, x], [c, d, y]] = m;
  const det = determinant(m);
  if (Math.abs(det) < 1e-8) throw new Error('Вырожденная матрица');
  return [[d / det, -b / det, (b * y - d * x) / det], [-c / det, a / det, (c * x - a * y) / det]];
}
