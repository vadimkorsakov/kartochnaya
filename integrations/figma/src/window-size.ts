export const DEFAULT_WINDOW = { width: 420, height: 570 };
export const WINDOW_PRESETS = [
  { id: 'compact', width: 360, height: 440 },
  { id: 'standard', ...DEFAULT_WINDOW },
  { id: 'wide', width: 780, height: 620 },
] as const;
export const WINDOW_SETTING = 'kartochnaya-window-size-v1';

export function windowSize(value: unknown) {
  if (!value || typeof value !== 'object' || !('width' in value) || !('height' in value) ||
      typeof value.width !== 'number' || typeof value.height !== 'number' ||
      !Number.isFinite(value.width) || !Number.isFinite(value.height)) return DEFAULT_WINDOW;
  return { width: Math.min(1100, Math.max(360, Math.round(value.width))),
    height: Math.min(950, Math.max(440, Math.round(value.height))) };
}
