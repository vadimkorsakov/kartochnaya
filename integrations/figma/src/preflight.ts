import type { Sha256Stats } from '../../../src/exchange/sha256.mjs';
import { decodeExchange } from '../../../src/exchange/index.mjs';
import { robotoFallbacks } from '../../../src/exchange/font-fallback.mjs';
import { asDiagnostic, checkpoint, fontKey, GateError, rigid, type AbortSignal, type Diagnostic, type Font, type Node, type Packet } from './model.ts';
import { decodeRaster } from './raster.ts';
import { FONT_FACES, LIMITS, type Mapping, type Metric, type Missing, type Summary } from './protocol.ts';

export type Progress = (phase: 'preflight' | 'pixels' | 'images' | 'fonts' | 'applying' | 'exporting', done: number, total: number) => void;

export const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const elapsed = (since: number) => Math.max(0, Date.now() - since);

export function writable(api: PluginAPI) {
  if (api.editorType !== 'figma' || api.mode !== 'default' || typeof api.commitUndo !== 'function' ||
      typeof api.createFrame !== 'function' || typeof api.group !== 'function') throw new GateError('host.read-only');
}

export function contextKey(api: PluginAPI) {
  return JSON.stringify([api.currentPage.id, api.currentPage.selection.map(node => node.id)]);
}

export class FontPlan {
  private available?: Map<string, Font>;
  private loaded = new Map<string, boolean>();
  private automatic = new Map<string, Font>();
  readonly missing = new Map<string, Missing>();
  readonly resolved = new Map<string, Font>();
  loads = 0;

  constructor(private readonly api: PluginAPI, private readonly requested: ReadonlyMap<string, Font>) {}

  private async ensure(font: Font, signal: AbortSignal) {
    checkpoint(signal);
    const key = fontKey(font);
    if (!this.loaded.has(key)) {
      this.loads++;
      try {
        await this.api.loadFontAsync(font);
        this.loaded.set(key, true);
      } catch {
        this.loaded.set(key, false);
      }
    }
    checkpoint(signal);
    return this.loaded.get(key);
  }

  search(query: string) {
    const words = query.toLowerCase().trim().split(/\s+/);
    return [...this.available?.values() ?? []].filter(({ family, style }) =>
      words.every(word => (family + ' ' + style).toLowerCase().includes(word))).slice(0, 60);
  }

  async check(mappings: Mapping[], signal: AbortSignal): Promise<{ missing: Missing[]; diagnostics: Diagnostic[]; substitutions: Mapping[] }> {
    if (!this.requested.size) {
      if (mappings.length) throw new GateError('font.mapping');
      return { missing: [], diagnostics: [], substitutions: [] };
    }
    if (!this.available) {
      const inventory = await this.api.listAvailableFontsAsync();
      checkpoint(signal);
      this.available = new Map(inventory.filter(({ fontName }) =>
        fontName.family.length > 0 && fontName.family.length <= 200 &&
        fontName.style.length > 0 && fontName.style.length <= 200).map(({ fontName: { family, style } }) => {
        const font = { family, style };
        return [fontKey(font), font];
      }));
      const families = new Set([...this.available.values()].map(font => font.family));
      for (const [key, face] of this.requested) {
        const available = this.available.has(key);
        if (!available || !await this.ensure(face, signal)) {
          this.missing.set(key, { face, reason: available ? 'load' : families.has(face.family) ? 'style' : 'family' });
        }
      }
    }
    const selected = new Map<string, Font>();
    for (const { from, to } of mappings) {
      const key = fontKey(from);
      if (!this.missing.has(key) || selected.has(key)) throw new GateError('font.mapping');
      selected.set(key, to);
    }
    const missing: Missing[] = [];
    const diagnostics: Diagnostic[] = [];
    const substitutions: Mapping[] = [];
    this.resolved.clear();
    for (const [key, face] of this.requested) {
      const absent = this.missing.get(key);
      if (!absent) {
        this.resolved.set(key, face);
        continue;
      }
      let substitute = selected.get(key);
      if (!substitute) {
        substitute = this.automatic.get(key);
        if (!substitute) for (const candidate of robotoFallbacks(face.style, [...this.available.values()]) as Font[]) {
          if (!await this.ensure(candidate, signal)) continue;
          this.automatic.set(key, substitute = candidate);
          break;
        }
      }
      if (!substitute) {
        missing.push(absent);
        continue;
      }
      if (!this.available.has(fontKey(substitute)) || !await this.ensure(substitute, signal)) {
        missing.push(absent);
        diagnostics.push({ code: 'font.substitute-unavailable', path: '', detail: key.slice(0, 320) });
        continue;
      }
      this.resolved.set(key, substitute);
      substitutions.push({ from: face, to: substitute });
      diagnostics.push({ code: 'font.substituted', path: '', detail:
        (face.family + ' / ' + face.style + ' → ' + substitute.family + ' / ' + substitute.style).slice(0, 320) });
    }
    return { missing, diagnostics, substitutions };
  }
}

export type Plan = {
  documents: Packet['documents']; measureFixedText: boolean; images: ReadonlyMap<string, string>; fonts: FontPlan;
  summary: Summary; diagnostics: Diagnostic[]; metrics: Metric[];
};

export async function planImport(api: PluginAPI, bytes: Uint8Array, signal: AbortSignal, progress: Progress, hashStats?: Sha256Stats): Promise<Plan> {
  writable(api);
  checkpoint(signal);
  progress('preflight', 0, 1);
  let start = Date.now();
  const result = decodeExchange(bytes, { limits: LIMITS, hashStats });
  const packet = result.value as Packet;
  const metrics: Metric[] = [{ name: 'decode-ms', value: elapsed(start) }];
  const faces = new Map<string, Font>();
  let firstList: string | undefined;
  const diagnostics = [...packet.diagnostics, ...result.warnings].map(diagnostic =>
    asDiagnostic(new GateError(diagnostic.code, diagnostic.path, diagnostic.detail)));
  let projectedNodes = 0;
  let markedLines = false;
  const visit = (item: Node & { extensions?: { kartochnaya?: { clipBaseHint?: string; boundarySourceHint?: string } } }, path: string) => {
    projectedNodes++;
    if (item.kind === 'line' && item.markers) {
      markedLines = true;
      projectedNodes += 1 + Number(item.markers.start !== 'none') + Number(item.markers.end !== 'none');
    }
    const hint = item.extensions?.kartochnaya;
    if (hint?.clipBaseHint || hint?.boundarySourceHint) diagnostics.push({ code: 'projection.clip-hint', path });
    if (item.kind === 'group') {
      if (!item.children.length) throw new GateError('projection.empty-group', path);
      item.children.forEach((child, i) => visit(child, path + '/children/' + i));
      return;
    }
    if (!rigid(item.transform)) throw new GateError('projection.affine', path);
    if (item.kind === 'text') {
      if (item.text.paragraphs && firstList === undefined) firstList = path;
      for (const { font } of [item.text.base, ...item.text.runs]) {
        if (font.family.length > 200 || font.style.length > 200) throw new GateError('font.name-size', path);
        faces.set(fontKey(font), font);
        if (faces.size > FONT_FACES) throw new GateError('font.face-budget', path);
      }
    } else {
      if (item.image && item.fill) throw new GateError('projection.paint-stack', path);
    }
  };
  packet.documents.forEach((document, d) => document.slides.forEach((slide, s) =>
    slide.nodes.forEach((node, n) => visit(node, '/documents/' + d + '/slides/' + s + '/nodes/' + n))));
  if (markedLines && projectedNodes > LIMITS.nodes) throw new GateError('projection.node-budget', '/documents');
  if (firstList) diagnostics.push({ code: 'projection.list-markers', path: firstList });
  if (diagnostics.length > 176) throw new GateError('diagnostics.budget');

  const assets = packet.assets;
  start = Date.now();
  for (const [index, asset] of assets.entries()) {
    progress('pixels', index, assets.length);
    await tick();
    checkpoint(signal);
    try { decodeRaster(asset); }
    catch (error) { throw new GateError(asDiagnostic(error, 'image.pixels').code, '/assets/' + index); }
  }
  metrics.push({ name: 'pixel-ms', value: elapsed(start) });
  const images = new Map<string, string>();
  start = Date.now();
  for (const [index, asset] of assets.entries()) {
    progress('images', index, assets.length);
    await tick();
    checkpoint(signal);
    try {
      const image = api.createImage(asset.bytes);
      const size = await image.getSizeAsync();
      checkpoint(signal);
      if (size.width !== asset.width || size.height !== asset.height) throw new GateError('image.host-dimensions');
      images.set(asset.id, image.hash);
    } catch (error) {
      throw new GateError(asDiagnostic(error, 'image.host').code, '/assets/' + index);
    }
  }
  metrics.push({ name: 'host-image-ms', value: elapsed(start) });
  return {
    documents: packet.documents, measureFixedText: packet.producer.id === 'kartochnaya', images, fonts: new FontPlan(api, faces), diagnostics, metrics,
    summary: {
      documents: packet.documents.map(({ name, slides }) => ({
        name, slides: slides.map(({ name, width, height }) => ({ name, width, height })),
      })),
      nodes: result.usage.nodes, assets: assets.length,
    },
  };
}
