import { ExchangeError } from '../../../src/exchange/index.mjs';

export type Matrix = [[number, number, number], [number, number, number]];
export type Solid = { color: string; opacity: number };
export type Gradient = {
  mode: 'LINEAR' | 'RADIAL'; start: [number, number]; end: [number, number]; opacity: number;
  stops: (Solid & { position: number })[];
};
export type Font = { family: string; style: string };
export type TextStyle = {
  font: Font; size: number; fill?: Solid; lineHeight: 'auto' | number | { unit: 'percent' | 'px'; value: number }; letterSpacing: number;
  decoration: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH'; textCase?: 'ORIGINAL' | 'UPPER' | 'LOWER';
  underline?: { pattern?: 'DOTTED' | 'WAVY'; color?: Solid; thickness?: number; offset?: number };
};
export type Text = {
  value: string; base: TextStyle; runs: (TextStyle & { start: number; end: number })[];
  align: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED'; vertical: 'TOP' | 'CENTER' | 'BOTTOM';
  clip?: true;
  paragraphs?: { start: number; end: number; list: 'ORDERED' | 'UNORDERED' }[];
};
type Common = {
  id: string; name: string; visible: boolean; locked: boolean;
  extensions?: { kartochnaya?: { version: number; recovery?: string; clipBaseHint?: string; boundarySourceHint?: string } };
};
type Leaf = Common & { w: number; h: number; transform: Matrix; opacity: number };
export type ImageRef = { id: string; mode: 'FIT' | 'FILL' | 'CROP'; transform?: Matrix; opacity?: number };
export type LineMarker = 'none' | 'arrow' | 'bar' | 'circle' | 'diamond' | 'square';
export type LineMarkers = { start: LineMarker; end: LineMarker; outline: boolean; height: number };
export type Shape = Leaf & {
  kind: 'rect' | 'ellipse' | 'vector' | 'line'; fill?: Solid; gradient?: Gradient;
  stroke?: Solid & {
    width: number; join?: 'ROUND' | 'BEVEL'; cap?: 'ROUND' | 'SQUARE';
    dash?: 'DASHED' | 'DOTTED'; dashProfile?: 'SHAPE' | 'VECTOR';
  };
  effect?: { kind: 'LAYER_BLUR'; radius: number } |
    { kind: 'DROP_SHADOW' | 'INNER_SHADOW'; radius: number; offset: [number, number]; color: string; opacity: number; spread?: number };
  effects?: NonNullable<Shape['effect']>[];
  markers?: LineMarkers;
  vector?: { data: string; winding: WindingRule };
  corner?: number; quadraticCorners?: [number, number]; image?: ImageRef;
};
export type Node = (Common & { kind: 'group'; children: Node[] }) | Shape | (Leaf & { kind: 'text'; text: Text; gradient?: Gradient });
export type Slide = { id: string; name: string; width: number; height: number; background?: Solid; nodes: Node[] };
export const TEMPLATE_FRAME = 'kartofx-template';
export const SERIES_FRAME = 'kartofx-series';
export type Document = { id: string; name: string; kind: 'card' | 'template'; slides: Slide[] };
export type Asset = { id: string; mime: 'image/png' | 'image/jpeg'; bytes: Uint8Array; width: number; height: number };
export type Diagnostic = { code: string; path: string; detail?: string; layerName?: string };
export type Packet = { producer: { id: string; version: string }; documents: Document[]; assets: Asset[]; diagnostics: Diagnostic[] };
export const fontKey = ({ family, style }: Font) => JSON.stringify([family, style]);

export class GateError extends Error {
  constructor(public code: string, public path = '', public detail?: string, public layerName?: string) { super(code); }
}

export function asDiagnostic(error: unknown, fallback = 'host.failure'): Diagnostic {
  if (error instanceof ExchangeError) {
    const { code, path, detail, layerName } = error.diagnostic as Diagnostic;
    return { code, path: path.slice(0, 512), layerName, ...(typeof detail === 'string' && { detail: detail.slice(0, 320) }) };
  }
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return {
      code: error.code.slice(0, 80),
      path: 'path' in error && typeof error.path === 'string' ? error.path.slice(0, 512) : '',
      ...('detail' in error && typeof error.detail === 'string' ? { detail: error.detail.slice(0, 320) } : {}),
      ...('layerName' in error && typeof error.layerName === 'string' ? { layerName: error.layerName.slice(0, 320) } : {}),
    };
  }
  return { code: fallback, path: '' };
}

export function multiply(left: Matrix, right: Matrix): Matrix {
  const [[a, b, x], [c, d, y]] = left;
  const [[e, f, u], [g, h, v]] = right;
  return [[a * e + b * g, a * f + b * h, a * u + b * v + x],
    [c * e + d * g, c * f + d * h, c * u + d * v + y]];
}

export function inverse([[a, b, x], [c, d, y]]: Matrix): Matrix {
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-8) throw new GateError('geometry.singular');
  return [[d / det, -b / det, (b * y - d * x) / det], [-c / det, a / det, (c * x - a * y) / det]];
}

export function rigid([[a, b], [c, d]]: Matrix) {
  return Math.abs(a * a + c * c - 1) < 1e-5 && Math.abs(b * b + d * d - 1) < 1e-5 && Math.abs(a * b + c * d) < 1e-5;
}

export function normalizeRigid(matrix: Matrix, w: number, h: number): Matrix | undefined {
  if (rigid(matrix)) return matrix;
  const [[a, b, tx], [c, d, ty]] = matrix;
  if (![a, b, c, d, tx, ty, w, h].every(Number.isFinite)) return undefined;
  const det = a * d - b * c;
  if (Math.abs(a * a + c * c - 1) >= 2e-4 || Math.abs(b * b + d * d - 1) >= 2e-4 ||
      Math.abs(a * b + c * d) >= 2e-4 || Math.abs(Math.abs(det) - 1) >= 2e-4) {
    return undefined;
  }
  const theta = Math.atan2(c, a);
  const sign = det < 0 ? -1 : 1;
  const cos = Math.cos(theta), sin = Math.sin(theta);
  const out: Matrix = [[cos, -sign * sin, tx], [sin, sign * cos, ty]];
  for (const [u, v] of [[0, 0], [w, 0], [0, h], [w, h]]) {
    const px = a * u + b * v + tx, py = c * u + d * v + ty;
    const rx = out[0][0] * u + out[0][1] * v + tx, ry = out[1][0] * u + out[1][1] * v + ty;
    if (Math.hypot(px - rx, py - ry) >= 0.05) return undefined;
  }
  return out;
}

export function checkpoint(signal: AbortSignal) {
  if (signal.aborted) throw new GateError('operation.cancelled');
}

// The sandbox has timers but no assumed browser AbortController API.
export type AbortSignal = { readonly aborted: boolean };
