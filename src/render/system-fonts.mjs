import { designFamily, fontBuffer } from './font-metadata.mjs';

const prefix = '@system:';
const references = new Map();
const variantKey = ({ weight, style }) => `${weight}:${style}`;

export const isSystemFont = family => typeof family === 'string' && family.startsWith(prefix);

export function systemFontReference(alias) {
  if (!isSystemFont(alias) || alias.length > 12_000) return;
  if (!references.has(alias)) {
    let value;
    try {
      const [family, entries, qualifier] = JSON.parse(decodeURIComponent(alias.slice(prefix.length)));
      const validName = name => typeof name === 'string' && name.length > 0 && name.length <= 200 && !/[\x00-\x1f]/.test(name);
      if (validName(family) && (qualifier === undefined || validName(qualifier)) && Array.isArray(entries) && entries.length > 0 && entries.length <= 64 &&
          entries.every(entry => Array.isArray(entry) && entry.length === 5 && Number.isInteger(entry[0]) && entry[0] >= 100 && entry[0] <= 900 &&
            ['normal', 'italic'].includes(entry[1]) && entry.slice(2).every(validName))) {
        value = { family, qualifier, faces: entries.map(([weight, style, face, postscriptName, fullName]) => ({ weight, style, face, postscriptName, fullName })) };
      }
    } catch { /* Invalid document references still use the renderer's fallback. */ }
    if (references.size >= 1000) references.delete(references.keys().next().value);
    references.set(alias, value);
  }
  return references.get(alias);
}

export function fontFamilyLabel(alias) {
  const reference = systemFontReference(alias);
  return reference ? reference.family + (reference.qualifier ? ` · ${reference.qualifier}` : '') : alias;
}

export const systemFamilyName = alias => systemFontReference(alias)?.family ?? alias;
const aliasFor = (family, faces, qualifier) => prefix + encodeURIComponent(JSON.stringify(qualifier ? [family, faces, qualifier] : [family, faces]));

function normalizedFace(font) {
  const family = font.family.trim(), face = font.style.trim() || 'Regular';
  const name = face.toLowerCase().replace(/[-_ ]/g, '');
  const weight = /extrablack|ultrablack|black|heavy/.test(name) ? 900 : /extrabold|ultrabold/.test(name) ? 800 :
    /semibold|demibold/.test(name) ? 600 : /bold/.test(name) ? 700 : /medium/.test(name) ? 500 :
    /extralight|ultralight/.test(name) ? 200 : /light/.test(name) ? 300 : /thin|hairline/.test(name) ? 100 : 400;
  const style = /italic|oblique|slanted/.test(name) ? 'italic' : 'normal';
  return [designFamily(family, face), [weight, style, face, font.postscriptName, font.fullName || font.postscriptName]];
}

export function embeddedFontPermitted(buffer) {
  // Only an inspectable single SFNT with installable/editable embedding is eligible.
  const data = new DataView(buffer);
  if (data.byteLength < 12 || ![0x00010000, 0x4f54544f, 0x74727565].includes(data.getUint32(0))) return false;
  const tables = data.getUint16(4);
  if (12 + tables * 16 > data.byteLength) return false;
  for (let at = 12; at < 12 + tables * 16; at += 16) {
    if (data.getUint32(at) !== 0x4f532f32) continue;
    const start = data.getUint32(at + 8), length = data.getUint32(at + 12);
    if (length < 10 || start + length > data.byteLength) return false;
    const flags = data.getUint16(start + 8);
    return flags === 0 || (flags & ~0x0108) === 0 && (flags & 8) === 8;
  }
  return false;
}

export function createSystemFonts({ query, createFace, fontSet, findFile = () => undefined }) {
  let catalog = new Map(), aliases = new Set();
  const manual = new Set(), loaded = new Map();
  const invalidateFailures = () => {
    for (const [key, state] of loaded) if (state.failed) loaded.delete(key);
  };

  async function refresh() {
    if (!query) throw new DOMException('Local Font Access API', 'NotSupportedError');
    const found = await query();
    const next = new Map(), families = new Map();
    for (const font of found) {
      const [family, entry] = normalizedFace(font);
      if (next.has(entry[3])) continue;
      next.set(entry[3], font);
      const id = family.toLowerCase();
      if (!families.has(id)) families.set(id, { family, entries: [] });
      families.get(id).entries.push(entry);
    }
    aliases = new Set([...families.values()].flatMap(({ family, entries }) => {
      const variants = new Map(), alternates = [];
      for (const entry of entries.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]) || a[3].localeCompare(b[3]))) {
        const key = entry[0] + ':' + entry[1];
        if (variants.has(key)) alternates.push(aliasFor(family, [entry], entry[2] === variants.get(key)[2] ? entry[3] : entry[2]));
        else variants.set(key, entry);
      }
      return [aliasFor(family, [...variants.values()]), ...alternates];
    }).filter(systemFontReference));
    catalog = next;
    invalidateFailures();
    return aliases.size;
  }

  function resolveFace(alias, weight = '400', style = 'normal') {
    const faces = systemFontReference(alias)?.faces ?? [];
    weight = weight === 'bold' ? 700 : weight === 'normal' ? 400 : weight;
    return faces.find(face => variantKey(face) === variantKey({ weight, style }));
  }

  // A file imported after a failed lookup must be tried immediately. Unbind
  // old in-memory aliases when their sources are removed or become ambiguous.
  function filesChanged() {
    for (const state of loaded.values()) {
      state.cancelled = true;
      if (state.registered) fontSet.delete(state.registered);
    }
    loaded.clear();
  }

  function request(alias, weight, style) {
    const face = resolveFace(alias, weight, style);
    const key = JSON.stringify([alias, face?.postscriptName]);
    if (loaded.has(key)) return { ...loaded.get(key), started: false };
    const state = { failed: false, ready: false };
    function register(font) {
      if (state.cancelled) return false;
      state.registered = font;
      fontSet.add(font);
      return true;
    }
    state.completion = (async () => {
      if (!face) return false;
      const descriptors = { weight: String(face.weight), style: face.style };
      try {
        const file = findFile(face);
        if (file) {
          try { return register(await createFace(alias, fontBuffer(file.data), descriptors).load()); }
          catch { /* Still try the exact installed face. */ }
        }
        const sources = [...new Set([face.postscriptName, face.fullName])].map(name => `local(${JSON.stringify(name)})`);
        return register(await createFace(alias, sources.join(','), descriptors).load());
      } catch {
        try {
          const bytes = await (await catalog.get(face.postscriptName)?.blob())?.arrayBuffer();
          if (!bytes || bytes.byteLength < 12 || new DataView(bytes).getUint32(0) === 0x74746366) return false;
          return register(await createFace(alias, bytes, descriptors).load());
        } catch { return false; }
      }
    })().then(ready => { state.ready = ready; state.failed = !ready; return ready; });
    loaded.set(key, state);
    return { ...state, started: true };
  }

  async function attach(family, fullName, weight, style) {
    const label = weight === 400 ? (style === 'italic' ? 'Italic' : 'Regular') :
      ([, 'Thin', 'Extra Light', 'Light', 'Regular', 'Medium', 'Semi Bold', 'Bold', 'Extra Bold', 'Black'][weight / 100] ?? String(weight)) +
      (style === 'italic' ? ' Italic' : '');
    const alias = aliasFor(family, [[weight, style, label, fullName, fullName]], fullName === family ? undefined : label);
    invalidateFailures();
    if (!await request(alias, weight, style).completion) return null;
    manual.add(alias);
    return alias;
  }

  async function portableBytes(alias, weight, style) {
    const face = resolveFace(alias, weight, style);
    if (!face) return;
    const file = findFile(face);
    const font = catalog.get(face.postscriptName);
    if (!font && !file) return;
    const blob = file ? null : await font.blob();
    const limit = 35 * 1024 ** 2;
    if (blob?.size > limit) return;
    const buffer = file ? fontBuffer(file.data) : await blob.arrayBuffer();
    if (!buffer || buffer.byteLength > limit) return;
    return embeddedFontPermitted(buffer) ? { buffer, face } : undefined;
  }

  return { supported: !!query, refresh, request, attach, resolveFace, portableBytes, filesChanged,
    canRead(alias, weight, style) {
      const face = resolveFace(alias, weight, style);
      return !!face && (catalog.has(face.postscriptName) || !!findFile(face));
    },
    status: (alias, weight, style) => (weight === undefined ? systemFontReference(alias)?.faces ?? [] : [resolveFace(alias, weight, style)])
      .some(face => face && loaded.get(JSON.stringify([alias, face.postscriptName]))?.ready),
    has: alias => aliases.has(alias) || manual.has(alias),
    restore: aliases => { for (const alias of aliases) if (systemFontReference(alias)) manual.add(alias); },
    manual: () => [...manual],
    families: () => [...new Set([...aliases, ...manual])],
  };
}
