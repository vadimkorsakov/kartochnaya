export const lineHeightMinimum = .001;
export const lineHeightLimits = Object.freeze({ percent: 5000, px: 50000 });

export function isExplicitLineHeight(value) {
  return value !== null && typeof value === 'object' && Object.hasOwn(lineHeightLimits, value.unit) &&
    Number.isFinite(value.value) && value.value >= lineHeightMinimum && value.value <= lineHeightLimits[value.unit];
}

export function isLineHeight(value) {
  return value === 'auto' || Number.isFinite(value) && value > 0 || isExplicitLineHeight(value);
}

export function sameLineHeight(a, b) {
  return a === b || isExplicitLineHeight(a) && isExplicitLineHeight(b) && a.unit === b.unit && a.value === b.value;
}

export function lineHeightDistance(value, fontSize) {
  if (value === 'auto') return 0;
  if (!isExplicitLineHeight(value)) return value * fontSize;
  return value.unit === 'px' ? value.value : value.value * fontSize / 100;
}

export function cssLineHeight(value, fontSize) {
  if (value === 'auto') return 'normal';
  if (!isExplicitLineHeight(value)) return String(value);
  return lineHeightDistance(value, fontSize) + 'px';
}
