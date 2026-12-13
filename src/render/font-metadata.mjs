// Read only bounded, uncompressed SFNT tables. A filename can help with
// display, but is never evidence that a file satisfies a system reference.
export function readFontMetadata(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 12) return {};
  const magic = view.getUint32(0), woff = magic === 0x774f4646;
  if (!woff && ![0x00010000, 0x4f54544f, 0x74727565].includes(magic)) return {};
  const start = woff ? 44 : 12, stride = woff ? 20 : 16;
  if (view.byteLength < start) return {};
  const count = view.getUint16(woff ? 12 : 4);
  if (count > 4096 || start + stride * count > view.byteLength) return {};
  const tables = new Map();
  for (let at = start; at < start + stride * count; at += stride) {
    const tag = view.getUint32(at), offset = view.getUint32(at + (woff ? 4 : 8)), length = view.getUint32(at + 12);
    if (woff && length !== view.getUint32(at + 8)) continue;
    if (offset + length <= view.byteLength) tables.set(tag, new DataView(buffer, offset, length));
  }
  const names = tables.get(0x6e616d65), os = tables.get(0x4f532f32);
  const fields = {}, scores = {};
  if (names?.byteLength >= 6) {
    const n = names.getUint16(2), base = names.getUint16(4);
    if (n > 4096 || base < 6 + n * 12) return {};
    for (let i = 0; i < n; i++) {
      const p = 6 + i * 12;
      if (p + 12 > names.byteLength) return {};
      const platform = names.getUint16(p), lang = names.getUint16(p + 4), id = names.getUint16(p + 6);
      const size = names.getUint16(p + 8), offset = base + names.getUint16(p + 10);
      if (![1,2,4,6,16,17].includes(id) || ![0,1,3].includes(platform) ||
          size > 1024 || offset + size > names.byteLength || (platform !== 1 && size % 2)) continue;
      const score = platform === 1 ? 1 : lang === 0x409 ? 4 : platform === 0 ? 3 : 2;
      if (scores[id] >= score) continue;
      let text = '';
      for (let j = 0; j < size; j += platform === 1 ? 1 : 2)
        text += String.fromCharCode(platform === 1 ? names.getUint8(offset+j) : names.getUint16(offset+j));
      if (!text.trim() || /[\x00-\x1f]/.test(text)) continue;
      fields[id] = text.trim();
      scores[id] = score;
    }
  }
  const weight = os?.byteLength >= 8 && os.getUint16(4);
  const width = os?.byteLength >= 8 && os.getUint16(6);
  const flags = os?.byteLength >= 64 ? os.getUint16(62) : undefined;
  return {
    family: fields[1], subfamily: fields[2], fullName: fields[4], postscriptName: fields[6],
    typographicFamily: fields[16], typographicSubfamily: fields[17],
    weight: weight >= 1 && weight <= 1000 ? weight : undefined,
    width: width >= 1 && width <= 9 ? width : undefined,
    style: flags === undefined ? undefined : flags & 0x201 ? 'italic' : 'normal',
  };
}

const widths = ['', 'Ultra Condensed', 'Extra Condensed', 'Condensed', 'Semi Condensed', '',
  'Semi Expanded', 'Expanded', 'Extra Expanded', 'Ultra Expanded'];
const stripStyle = name => name.replace(/(italic|oblique|slanted)$/i, '').trim().replace(/[-_]+$/, '')
  .replace(/(?:^|[ _-]+)((?:extra|ultra|semi|demi)?[ -]?(?:light|bold|black)|thin|normal|regular|book|medium|heavy|[1-9]00)$/i, '').trim();

// Canvas stores weight and italic, but has no width axis. Preserve design
// variants as distinct families even when ID 16 groups all of them together.
export function designFamily(family, subfamily, legacyFamily, width) {
  let variant = stripStyle(subfamily || '');
  if (!variant && legacyFamily?.toLowerCase().startsWith(family.toLowerCase() + ' '))
    variant = stripStyle(legacyFamily.slice(family.length + 1));
  if (variant && !family.toLowerCase().endsWith(variant.toLowerCase())) family += ' ' + variant;
  if (widths[width] && !/condensed|expanded|narrow|wide|extended|compressed/i.test(family)) family += ' ' + widths[width];
  return family;
}

export function fontBuffer(data) {
  if (typeof data !== 'string' || data.length > 50 * 1024 ** 2 || !/^data:[^,]*;base64,/i.test(data)) return;
  const encoded = data.slice(data.indexOf(',') + 1);
  try {
    return (Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded) : Uint8Array.from(atob(encoded), c => c.charCodeAt(0))).buffer;
  } catch { return undefined; }
}

const cache = new WeakMap();
export function recordMetadata(record) {
  if (!cache.has(record) || cache.get(record).data !== record.data) {
    const buffer = fontBuffer(record.data);
    cache.set(record, {data: record.data, metadata: buffer ? readFontMetadata(buffer) : {}});
  }
  return cache.get(record).metadata;
}
