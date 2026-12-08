/** @type {[RegExp, number][]} */
const weights = [
  [/thin|hairline/, 100], [/extralight|ultralight/, 200], [/light/, 300],
  [/medium/, 500], [/semibold|demibold|demi/, 600], [/extrabold|ultrabold/, 800],
  [/bold/, 700], [/black|heavy/, 900],
];
const namedWeights = ['Thin', 'ExtraLight', 'Light', 'Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold', 'Black'];

export function robotoFaceName(weight, style) {
  const name = namedWeights[Number(weight) / 100 - 1];
  if (!name || (style !== 'normal' && style !== 'italic')) return;
  return style === 'normal' ? name : name === 'Regular' ? 'Italic' : name + ' Italic';
}

export function exchangeFaceStyle(name) {
  const clean = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const weight = weights.find(([pattern]) => pattern.test(clean))?.[1] ??
    Number(clean.match(/^[1-9]00/)?.[0] ?? 400);
  return { weight, italic: /italic|oblique|slanted/.test(clean) };
}

export function robotoFallbacks(style, faces) {
  const requested = exchangeFaceStyle(style);
  function score(face) {
    const name = face.face ?? face.style;
    const actual = exchangeFaceStyle(name);
    return 10000 * Number(actual.italic !== requested.italic) +
      1000 * Number(/condensed|narrow|expanded/i.test(name)) +
      Math.abs(actual.weight - requested.weight);
  }
  return faces.filter(face => face.family === 'Roboto').sort((a, b) => score(a) - score(b));
}
