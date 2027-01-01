// Preserve the template/CSS bytes; embed one bundled classic browser script.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';

import { compileJavaScript, sourceRoot } from './compile-javascript.mjs';
export { compileJavaScript, sourceRoot } from './compile-javascript.mjs';

export const slots = [
  { marker: '{{KARTOCHNAYA:LEGACY_01_CSS}}', file: 'styles/legacy-01.css', opening: '<style>', closing: '</style>' },
  { marker: '{{KARTOCHNAYA:LEGACY_02_CSS}}', file: 'styles/legacy-02.css', opening: '<style id="v044-fixes">', closing: '</style>' },
  { marker: '{{KARTOCHNAYA:MOBILE_RICH_TEXT_CSS}}', file: 'editor/mobile-rich-text/view.css', opening: '<style id="mobile-rich-text-style">', closing: '</style>' },
  { marker: '{{KARTOCHNAYA:ROBOTO_CSS}}', file: 'styles/roboto.css', opening: '<style id="roboto-style">', closing: '</style>' },
  { marker: '{{KARTOCHNAYA:DESIGN_SYSTEM_CSS}}', file: 'styles/design-system.css', opening: '<style id="design-system-style">', closing: '</style>' },
  { marker: '{{KARTOCHNAYA:MOBILE_EDITOR_CSS}}', file: 'styles/mobile-editor.css', opening: '<style id="mobile-editor-style">', closing: '</style>' },
  { marker: '{{KARTOCHNAYA:HOME_CSS}}', file: 'styles/home.css', opening: '<style id="home-style">', closing: '</style>' },
  { marker: '{{KARTOCHNAYA:EDITOR_JS}}', file: 'editor.js', opening: '<script>', closing: '</script>' },
];

const iconNames = new Set(['text', 'brush', 'shapes', 'pen', 'select', 'move',
  'hand', 'assets', 'photo', 'undo', 'redo', 'history']);

function validatePNG(bytes) {
  if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw Error('Invalid PNG signature');
  const imageData = [];
  let offset = 8, ended = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
    if (end > bytes.length) throw Error('Truncated PNG chunk');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw Error('Invalid PNG chunk CRC');
    if (offset === 8 && (type !== 'IHDR' || length !== 13
      || !bytes.readUInt32BE(offset + 8) || !bytes.readUInt32BE(offset + 12))) throw Error('Invalid PNG header');
    if (type === 'IDAT') imageData.push(bytes.subarray(offset + 8, end - 4));
    offset = end;
    if (type === 'IEND') {
      if (length !== 0 || offset !== bytes.length) throw Error('Invalid PNG end');
      ended = true;
      break;
    }
  }
  if (!ended || !imageData.length) throw Error('Incomplete PNG');
  if (!inflateSync(Buffer.concat(imageData)).length) throw Error('Empty PNG image data');
}

async function embedIcons(template, directory) {
  const text = template.toString('utf8');
  const pattern = /__KARTOCHNAYA_ICON_([A-Z]+)__/g;
  const replacements = new Map();
  // First occurrence order is stable; read repeated images only once per build.
  for (const [marker, identifier] of text.matchAll(pattern)) {
    if (replacements.has(marker)) continue;
    const name = identifier.toLowerCase();
    if (!iconNames.has(name)) throw Error(`Unknown inline icon marker: ${marker}`);
    const file = resolve(directory, 'assets/inline-icons', `${name}.png`);
    let bytes;
    try {
      bytes = await readFile(file);
      validatePNG(bytes);
    } catch (cause) {
      throw new Error(`Invalid inline icon ${name}: ${cause.message}`, { cause });
    }
    replacements.set(marker, `data:image/png;base64,${bytes.toString('base64')}`);
  }
  const expanded = text.replace(pattern, marker => replacements.get(marker));
  if (expanded.includes('__KARTOCHNAYA_ICON')) throw Error('Malformed or unresolved inline icon marker');
  return Buffer.from(expanded);
}

async function embedRoboto(css, directory) {
  let content = css.toString('utf8');
  for (const [name, marker] of [['roboto', 'ROBOTO'], ['roboto-italic', 'ROBOTO_ITALIC']]) {
    const bytes = await readFile(resolve(directory, 'assets/fonts', name + '.woff2'));
    if (bytes.toString('ascii', 0, 4) !== 'wOF2') throw Error('Invalid WOFF2 font ' + name);
    content = content.replace('__KARTOCHNAYA_FONT_' + marker + '__', 'data:font/woff2;base64,' + bytes.toString('base64'));
  }
  const license = await readFile(resolve(directory, 'assets/fonts/Roboto-OFL.txt'), 'utf8');
  return Buffer.from('/*\n' + license.trim() + '\n*/\n' + content);
}


async function embedDesignSystem(css, directory) {
  let content = css.toString('utf8');
  const fonts = [['GOOGLE_SANS', 'google-sans-v14.000.woff2'],['SYMBOLS', 'symbols.woff2'],
    ['MANROPE_LATIN','manrope-latin-wght-normal.woff2'], ['MANROPE_CYRILLIC','manrope-cyrillic-wght-normal.woff2']];
  for (const [marker, name] of fonts) {
    const token = '__KARTOCHNAYA_FONT_' + marker + '__';
    if (content.split(token).length !== 2) throw Error('Missing or repeated font marker: ' + token);
    const bytes = await readFile(resolve(directory, 'assets/design-system', name));
    if (bytes.toString('ascii', 0, 4) !== 'wOF2') throw Error('Invalid WOFF2 font ' + name);
    content = content.replace(token, 'data:font/woff2;base64,' + bytes.toString('base64'));
  }
  const glyphs = await readFile(resolve(directory, 'assets/design-system/symbols.codepoints'), 'utf8');
  for (const [name, code] of [['add','e145'],['remove','e15b'],['fit_screen','ea10'],['image','e3f4'],['ios_share','e6b8'],['code','e86f'],['archive','e149'],['light_mode','e518'],['dark_mode','e51c'],['check','e668'],['settings','e8b8'],
    ['format_size','e245'],['format_line_spacing','e240'],['format_letter_spacing','f773'],['format_italic','e23f'],
    ['format_align_justify','e235'],['tune','e429'],['dock_to_right','f7e4'],['open_in_new','e89e'],['fit_page','f77a']]) {
    if (!glyphs.split(/\r?\n/).includes(name + ' ' + code)) throw Error('Unexpected Material Symbols codepoint: ' + name);
  }
  const licenses = await Promise.all(['GoogleSans-OFL.txt', 'Symbols-Apache-2.0.txt', 'manrope.txt'].map(name => readFile(resolve(directory, 'assets/design-system', name), 'utf8')));
  return Buffer.from('/*\n' + licenses.join('\n').replaceAll('*/', '* /') + '\n*/\n' + content);
}

export async function compileHTML(directory = sourceRoot, options = {}) {
  const template = await embedIcons(await readFile(resolve(directory, 'index.template.html')), directory);
  const chunks = [];
  let cursor = 0;
  // The pinned pre-M2.2.1 profiling snapshots predate the mobile editor CSS slot.
  // Normal builds always require every current slot; unexpected legacy markers still fail closed.
  const templateSlots = options.historicalProfile === true
    ? slots.filter(slot => !['editor/mobile-rich-text/view.css', 'styles/roboto.css', 'styles/design-system.css', 'styles/mobile-editor.css', 'styles/home.css'].includes(slot.file)) : slots;
  for (const { marker, file, opening, closing } of templateSlots) {
    const token = Buffer.from(marker);
    const offset = template.indexOf(token);
    if (offset < cursor || template.indexOf(token, offset + token.length) !== -1) {
      throw new Error(`Missing, repeated or out-of-order marker: ${marker}`);
    }
    if (!template.subarray(offset - Buffer.byteLength(opening), offset).equals(Buffer.from(opening))
      || !template.subarray(offset + token.length, offset + token.length + Buffer.byteLength(closing)).equals(Buffer.from(closing))) {
      throw new Error(`Marker must occupy its original tag: ${marker}`);
    }
    const literal = template.subarray(cursor, offset);
    if (literal.includes(Buffer.from('{{KARTOCHNAYA:'))) throw new Error('Unexpected source marker');
    let content = file === 'editor.js' ? await compileJavaScript(directory, options) : await readFile(resolve(directory, file));
    if (file === 'styles/roboto.css') content = await embedRoboto(content, directory);
    if (file === 'styles/design-system.css') content = await embedDesignSystem(content, directory);
    chunks.push(literal, content);
    cursor = offset + token.length;
  }
  const tail = template.subarray(cursor);
  if (tail.includes(Buffer.from('{{KARTOCHNAYA:'))) throw new Error('Unexpected source marker');
  return Buffer.concat([...chunks, tail]);
}
