import { exchangeFontKey } from './kartochnaya-import.mjs';
import { robotoFaceName } from '../font-fallback.mjs';
import { isSystemFont, systemFamilyName, systemFontReference } from '../../render/system-fonts.mjs';

const regular = ['Regular', '400', 'normal'];
const bold = ['Bold', '700', 'normal'];
const italic = ['Italic', '400', 'italic'];
const boldItalic = ['Bold Italic', '700', 'italic'];
const regularBold = [regular, bold];
const classic = [...regularBold, italic, boldItalic];
const localFamilies = new Map([
  ...['Arial', 'Georgia', 'Verdana', 'Trebuchet MS', 'Times New Roman', 'Courier New',
    'Liberation Sans', 'Liberation Serif', 'Liberation Mono'].map(family => [family, classic]),
  ['Tahoma', regularBold], ['Impact', [regular]],
]);
const key = (family, face) => exchangeFontKey({ family: family.toLowerCase(), style: face.toLowerCase() });

function robotoSource(fontSet, style) {
  return [...fontSet].find(face => face.family.replaceAll('"', '').toLowerCase() === 'roboto' &&
    face.style === style && face.weight === '100 900');
}

async function loadRobotoSource(face) {
  if (!face) return false;
  try { return (await face.load()).status === 'loaded'; }
  catch { return false; }
}

export async function loadBundledRoboto(fontSet = document.fonts) {
  await Promise.all(['normal', 'italic'].map(style => loadRobotoSource(robotoSource(fontSet, style))));
}

export function isBundledRobotoReady(family, style, fontSet = document.fonts) {
  return family.toLowerCase() === 'roboto' && robotoSource(fontSet, style)?.status === 'loaded';
}

export function createBrowserExchangeFonts(records, fontSet = document.fonts, system) {
  const available = new Map();
  const customFamilies = new Set(records.map(record => record.family.toLowerCase()));
  function add(family, [face, weight, style], probe) {
    available.set(key(family, face), { family, face, weight: String(weight), style, probe });
  }
  for (const [family, faces] of localFamilies) {
    if (customFamilies.has(family.toLowerCase())) continue;
    for (const [face, weight, style] of faces) {
      // CSS local() resolves an actual full face. FontFaceSet.check() alone
      // returns true even for an uninstalled family with system fallback.
      const names = face === 'Regular' ? [family, family + ' Regular'] : [family + ' ' + face];
      add(family, [face, weight, style], async () => {
        try {
          const font = new FontFace('Kartochnaya Exchange Probe', names.map(name => 'local(' + JSON.stringify(name) + ')').join(','));
          await font.load();
          return font.status === 'loaded';
        } catch { return false; }
      });
    }
  }
  for (const style of ['normal', 'italic']) {
    const source = robotoSource(fontSet, style);
    if (!source) continue;
    for (let value = 100; value <= 900; value += 100) {
      const weight = String(value);
      if (records.some(record => record.family.toLowerCase() === 'roboto' &&
        String(record.weight) === weight && record.style === style)) continue;
      const face = robotoFaceName(weight, style);
      add('Roboto', [face, weight, style], () => loadRobotoSource(source));
    }
  }
  for (const record of records) {
    if (!record.exchangeStyle) continue;
    add(record.family, [record.exchangeStyle, record.weight, record.style], () =>
      [...fontSet].some(face => face.status === 'loaded' &&
        face.family.replaceAll('"', '').toLowerCase() === record.family.toLowerCase() &&
        face.weight === String(record.weight) && face.style === record.style));
  }
  async function localFace(alias, face) {
    if (face && await system?.prepare(alias, face.weight, face.style))
      return { family: alias, face: face.face, weight: String(face.weight), style: face.style };
  }
  const probes = new Map();
  async function verified(entry) {
    if (!entry) return undefined;
    if (!probes.has(entry)) probes.set(entry, Promise.resolve(entry.probe()));
    if (await probes.get(entry)) return { family: entry.family, face: entry.face, weight: entry.weight, style: entry.style };
  }
  return {
    async resolve({ family, style }) {
      const installed = await verified(available.get(key(family, style)));
      if (installed) return installed;
      for (const alias of new Set([...(system?.families() ?? []), ...records.filter(record => isSystemFont(record.family)).map(record => record.family)])) {
        const reference = systemFontReference(alias);
        if (reference?.family.toLowerCase() !== family.toLowerCase()) continue;
        const face = reference.faces.find(face => face.face.toLowerCase() === style.toLowerCase());
        const match = await localFace(alias, face);
        if (match) return match;
      }
    },
    async nativeFace({ family, weight, style }) {
      if (isSystemFont(family)) return (await localFace(family, system?.resolveFace(family, weight, style)))?.face;
      const expected = String(weight === 'normal' ? 400 : weight === 'bold' ? 700 : weight);
      const entry = [...available.values()].find(item =>
        item.family.toLowerCase() === family.toLowerCase() && item.weight === expected && item.style === style);
      return (await verified(entry))?.face;
    },
    async choices() {
      const candidates = await Promise.all([...available.values()].map(verified));
      return candidates.filter(Boolean).map(face => isSystemFont(face.family) ? { ...face, label: systemFamilyName(face.family) } : face);
    },
  };
}
