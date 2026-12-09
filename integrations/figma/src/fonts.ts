import { fontKey, GateError, type Font } from './model.ts';
import { exchangeFaceStyle } from '../../../src/exchange/font-fallback.mjs';

const observedFaces = new WeakMap<PluginAPI, Map<string, FontVariationSettings>>();
const maxObservedFaces = 96;
const robotoNamedStyle = /^(?:(?:Thin|ExtraLight|Light|Medium|SemiBold|Bold|ExtraBold|Black)(?: Italic)?|Italic|Regular)$/;

function robotoPreset(face: Font): [string, number][] | undefined {
  // Plugin API readback of all 18 standard faces. The catalog can omit axes
  // even though text ranges report them. Use exact presets for these faces.
  if (face.family === 'Roboto' && robotoNamedStyle.test(face.style))
    return [['wdth', 100], ['wght', exchangeFaceStyle(face.style).weight]];
}

function axesOf(font: FontName) {
  const axes = font.variationSettings;
  if (axes === undefined) return [];
  if (!axes || typeof axes !== 'object' || Array.isArray(axes)) return;
  const entries = Object.entries(axes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (entries.length > 64 || entries.some(([tag, value]) => !/^[ -~]{4}$/.test(tag) || !Number.isFinite(value))) return;
  return entries;
}

function equalAxes(left: [string, number][], right?: [string, number][]) {
  return right?.length === left.length && left.every(([tag, value], i) => right[i][0] === tag && right[i][1] === value);
}

// Capture the runtime's readback immediately after assigning a named face without any axis override.
export function observeNamedFace(api: PluginAPI, requested: Font, actual: TextNode['fontName']) {
  if (typeof actual === 'symbol' || fontKey(requested) !== fontKey(actual)) return;
  const axes = axesOf(actual);
  if (!axes?.length) return;
  const observed = observedFaces.get(api) ?? new Map<string, FontVariationSettings>();
  const key = fontKey(requested);
  if (observed.has(key)) observed.delete(key);
  else if (observed.size >= maxObservedFaces) observed.delete(observed.keys().next().value!);
  observed.set(key, Object.fromEntries(axes));
  observedFaces.set(api, observed);
}

type Variation = { key: string; face: Font; axes: [string, number][]; path: string; layerName?: string };

export function exportFontChecks(api: PluginAPI) {
  const fonts = new Map<string, Variation>();
  const keys = new Set<string>();

  function read(descriptor: FontName, path: string, layerName?: string): Font {
    const { family, style } = descriptor;
    if (typeof family !== 'string' || typeof style !== 'string' || !family.trim() || !style.trim() ||
        Array.from(family).length > 200 || Array.from(style).length > 200) {
      throw new GateError('export.font-descriptor', path);
    }
    const axes = axesOf(descriptor);
    if (!axes) throw new GateError('export.font-descriptor', path, (family + ' / ' + style).slice(0, 320));
    const face = { family, style };
    const key = fontKey(face);
    keys.add(key);
    const signature = JSON.stringify([key, axes, layerName]);
    if (!fonts.has(signature)) fonts.set(signature, { key, face, axes, path, layerName });
    return face;
  }

  async function verify() {
    if (!fonts.size) return [];
    const named = new Map<string, [string, number][] | undefined>();
    const families = new Set<string>();
    for (const { fontName } of await api.listAvailableFontsAsync()) {
      families.add(fontName.family);
      const key = fontKey(fontName);
      if (!keys.has(key)) continue;
      const axes = axesOf(fontName);
      if (!named.has(key)) named.set(key, axes);
      else if (!axes || !equalAxes(axes, named.get(key))) named.set(key, undefined);
    }
    const diagnostics = [];
    for (const { key, face, axes, path, layerName } of fonts.values()) {
      const catalog = named.get(key);
      const observed = observedFaces.get(api)?.get(key);
      const preset = catalog?.length ? catalog : observed ? Object.entries(observed) : robotoPreset(face);
      const weight = axes.find(([tag]) => tag === 'wght')?.[1];
      const differs = Boolean(observed && !catalog?.length && !equalAxes(axes,preset)) || preset?.some(([tag,value]) => axes.some(([actualTag, actual]) => tag === actualTag && actual !== value));
      const code = !families.has(face.family) ? 'export.font-family-missing' :
        !named.has(key) ? 'export.font-style-missing' :
        !axes.length || equalAxes(axes, preset) ? undefined :
        differs || weight !== undefined && weight !== exchangeFaceStyle(face.style).weight
          ? 'export.font-axes' : 'export.font-axes-unverified';
      if (code) {
        const label = face.family + ' / ' + face.style;
        const detail = axes.length ? label + ' · ' + axes.map(([tag, value]) => tag + '=' + value).join(', ') : label;
        diagnostics.push({ severity: 'warning' as const, code, path, layerName, detail: detail.slice(0, 320) });
      }
    }
    return diagnostics;
  }

  return { read, verify };
}
