import { exchangeFontKey } from './kartochnaya-import.mjs';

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

export function createBrowserExchangeFonts(records, fontSet = document.fonts) {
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
  for (const record of records) {
    if (!record.exchangeStyle) continue;
    add(record.family, [record.exchangeStyle, record.weight, record.style], () =>
      [...fontSet].some(face => face.status === 'loaded' &&
        face.family.replaceAll('"', '').toLowerCase() === record.family.toLowerCase() &&
        face.weight === String(record.weight) && face.style === record.style));
  }
  const probes = new Map();
  async function verified(entry) {
    if (!entry) return undefined;
    if (!probes.has(entry)) probes.set(entry, Promise.resolve(entry.probe()));
    if (await probes.get(entry)) return { family: entry.family, face: entry.face, weight: entry.weight, style: entry.style };
  }
  return {
    resolve: ({ family, style }) => verified(available.get(key(family, style))),
    async nativeFace({ family, weight, style }) {
      const expected = String(weight === 'normal' ? 400 : weight === 'bold' ? 700 : weight);
      const entry = [...available.values()].find(item =>
        item.family.toLowerCase() === family.toLowerCase() && item.weight === expected && item.style === style);
      return (await verified(entry))?.face;
    },
    async choices() {
      const candidates = await Promise.all([...available.values()].map(verified));
      return candidates.filter(Boolean);
    },
  };
}
