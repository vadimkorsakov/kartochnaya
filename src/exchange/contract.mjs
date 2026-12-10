import { cap, childPath, fail, hasOwn, stringBytes, warn } from './data.mjs';
import { GRADIENT_STOP_LIMIT } from './gradients.mjs';
import { VECTOR_LIMITS } from './vector-path.mjs';
import { lineHeightLimits, lineHeightMinimum } from '../model/line-height.mjs';

export const EXCHANGE_FORMAT = 'kartochnaya-figma-exchange';
export const EXCHANGE_VERSION = Object.freeze({ major: 1, minor: 0 });
export const TYPOGRAPHY_VERSION = Object.freeze({ major: 1, minor: 1 });
export const GRAPHICS_VERSION = Object.freeze({ major: 1, minor: 2 });
export const ADVANCED_VERSION = Object.freeze({ major: 1, minor: 3 });
export const EFFECT_RADIUS_LIMIT = 42;
export const LAYER_BLUR_RADIUS_LIMIT = 300;
// Figma clamps a shadow radius to 250, equivalent to Canvas blur(125px).
export const SHADOW_RADIUS_LIMIT = 125;
export const SHADOW_SPREAD_LIMIT = 40;
const GRAPHICS_CAPABILITIES = ['shape.vector-path', 'paint.gradient', 'shape.line', 'paint.stroke-style', 'image.crop', 'image.paint-opacity', 'effect.basic', 'effect.extended'];
const TYPOGRAPHY_CAPABILITIES = ['text.lists', 'text.underline', 'text.clip'];
const ADVANCED_CAPABILITIES = ['shape.line-markers', 'text.auto-line-height', 'text.explicit-line-height', 'text.underline-metrics', 'effect.stack', 'effect.alpha-shadow'];
const PROFILE_CAPABILITIES = [...ADVANCED_CAPABILITIES, ...TYPOGRAPHY_CAPABILITIES, 'shape.quadratic-corners', 'shape.round-stroke-join', ...GRAPHICS_CAPABILITIES];
const CAPABILITIES = new Set(['raster.png', 'raster.jpeg', ...PROFILE_CAPABILITIES]);

function hasUnderline(text) {
  return Boolean(text.base.underline || text.runs.some(run => run.underline));
}

/** The writer opts in only when the projected documents carry new semantics. */
export function typographyEnvelope(documents, capabilities = []) {
  const requiredCapabilities = new Set(capabilities);
  function visit(node) {
    if (node.kind === 'group') node.children.forEach(visit);
    if (node.image?.mode === 'CROP') requiredCapabilities.add('image.crop');
    if (node.image?.opacity !== undefined) requiredCapabilities.add('image.paint-opacity');
    if (node.kind === 'line') requiredCapabilities.add('shape.line');
    if (node.markers) requiredCapabilities.add('shape.line-markers');
    if (node.stroke && (node.stroke.dash || node.stroke.cap || node.stroke.join === 'BEVEL')) requiredCapabilities.add('paint.stroke-style');
    if (node.effects) requiredCapabilities.add('effect.stack');
    for (const effect of node.effects ?? (node.effect ? [node.effect] : [])) {
      requiredCapabilities.add('effect.basic');
      if (effect.radius > EFFECT_RADIUS_LIMIT || effect.spread !== undefined) requiredCapabilities.add('effect.extended');
      if (effect.kind === 'DROP_SHADOW' && translucentShadowSource(node)) requiredCapabilities.add('effect.alpha-shadow');
    }
    if (node.gradient) requiredCapabilities.add('paint.gradient');
    if (node.kind === 'vector') requiredCapabilities.add('shape.vector-path');
    if (node.quadraticCorners) requiredCapabilities.add('shape.quadratic-corners');
    if (node.stroke?.join === 'ROUND') requiredCapabilities.add('shape.round-stroke-join');
    if (node.kind !== 'text') return;
    if (node.text.clip) requiredCapabilities.add('text.clip');
    if ([node.text.base, ...node.text.runs].some(style => style.lineHeight === 'auto')) requiredCapabilities.add('text.auto-line-height');
    if ([node.text.base, ...node.text.runs].some(style => typeof style.lineHeight === 'object')) requiredCapabilities.add('text.explicit-line-height');
    if (node.text.paragraphs) requiredCapabilities.add('text.lists');
    if (hasUnderline(node.text)) requiredCapabilities.add('text.underline');
    if ([node.text.base, ...node.text.runs].some(style => style.underline?.thickness !== undefined || style.underline?.offset !== undefined)) {
      requiredCapabilities.add('text.underline-metrics');
    }
  }
  for (const document of documents) for (const slide of document.slides) slide.nodes.forEach(visit);
  const version = profileVersion(requiredCapabilities);
  return { version, minReader: version, requiredCapabilities: [...requiredCapabilities] };
}

export function translucentShadowSource(node) {
  return node.opacity !== 1 || node.fill?.opacity !== 1 || Boolean(node.stroke && node.stroke.opacity !== 1);
}

function profileVersion(capabilities) {
  if (ADVANCED_CAPABILITIES.some(capability => capabilities.has(capability))) return ADVANCED_VERSION;
  if (GRAPHICS_CAPABILITIES.some(capability => capabilities.has(capability))) return GRAPHICS_VERSION;
  return PROFILE_CAPABILITIES.some(capability => capabilities.has(capability)) ? TYPOGRAPHY_VERSION : EXCHANGE_VERSION;
}

export function requireProfileCapability(context, capability, path) {
  if (!context.capabilities.has(capability)) fail('capability.required', path, capability);
  context.usedProfileCapabilities.add(capability);
}

export function checkProfileUsage(context) {
  for (const capability of PROFILE_CAPABILITIES) {
    if (context.capabilities.has(capability) && !context.usedProfileCapabilities.has(capability)) {
      fail('capability.unused', '/requiredCapabilities', capability);
    }
  }
}

const ref = name => ({ $ref: '#/$defs/' + name });
const string = (maxLength, minLength = 0) => ({ type: 'string', maxLength, minLength });
const pattern = (expression, maxLength, minLength = 1) => ({ ...string(maxLength, minLength), pattern: expression + '(?![\\s\\S])' });
const number = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const integer = (minimum, maximum) => ({ ...number(minimum, maximum), type: 'integer' });
const array = (items, minItems = 0, maxItems) => ({ type: 'array', items, minItems, ...(maxItems === undefined ? {} : { maxItems }) });
const record = (properties, required) => ({ type: 'object', properties, required, additionalProperties: true });
const enumeration = (...values) => ({ enum: values });
const bool = { type: 'boolean' };
const id = string(200, 1);
const name = string(200);
const assetId = pattern('^[a-f0-9]{64}', 64);
const slug = pattern('^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*', 80);
const hintId = pattern('^(?![a-zA-Z][a-zA-Z0-9+.-]*:)[^/\\\\?#\\u0000-\\u001f\\u007f]+', 200);
const component = integer(0, 65534);
const dimensions = { width: integer(1, 8192), height: integer(1, 8192) };
const origin = record({ source: slug, sourceId: hintId }, ['source', 'sourceId']);
const extensions = ref('extensions');
const metadata = { provenance: ref('provenance'), extensions };

const common = { id, name, visible: bool, locked: bool, ...metadata };
const commonKeys = ['kind', 'id', 'name', 'visible', 'locked'];
const leaf = {
  ...common, w: number(0.01, 50_000), h: number(0.01, 50_000),
  transform: ref('matrix'), opacity: number(0, 1),
};
const leafKeys = [...commonKeys, 'w', 'h', 'transform', 'opacity'];
const graphic = { ...leaf, effect: ref('effect'), effects: array(ref('effect'), 2, 4), fill: ref('solid'), gradient: ref('gradient'), stroke: ref('stroke'), image: ref('image') };
const style = {
  font: record({ family: id, style: id, variationSettings: false }, ['family', 'style']),
  size: number(0.01, 4096),
  fill: ref('solid'),
  letterSpacing: number(-4096, 4096),
  lineHeight: { anyOf: [enumeration('auto'), number(0.01, 50), ...Object.entries(lineHeightLimits).map(([unit, limit]) =>
    record({ unit: enumeration(unit), value: number(lineHeightMinimum, limit) }, ['unit', 'value']))] },
  decoration: enumeration('NONE', 'UNDERLINE', 'STRIKETHROUGH'),
  textCase: { ...enumeration('ORIGINAL', 'UPPER', 'LOWER'), default: 'ORIGINAL' },
  underline: ref('underline'),
};
const styleKeys = ['font', 'size', 'letterSpacing', 'lineHeight', 'decoration'];
const matrixRow = array(number(-1_000_000, 1_000_000), 3, 3);

const docEntry = { path: pattern('^documents/[a-z0-9][a-z0-9-]{0,31}\\.json', 47), bytes: integer(1, 4 * 1024 ** 2), sha256: assetId };
const assetEntry = {
  path: pattern('^assets/[a-f0-9]{64}\\.(?:png|jpeg)', 76),
  bytes: integer(1, 8 * 1024 ** 2), sha256: assetId,
  mime: enumeration('image/png', 'image/jpeg'), codec: enumeration('png', 'jpeg'), ...dimensions,
};
const envelope = {
  format: { const: EXCHANGE_FORMAT },
  version: ref('version'),
  minReader: ref('version'),
  producer: record({ id: slug, version: string(80, 1) }, ['id', 'version']),
  createdAt: pattern('^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z', 24),
  requiredCapabilities: array(slug, 0, 32),
  diagnostics: array(ref('diagnostic')),
  ...metadata,
};
const envelopeKeys = ['format', 'version', 'minReader', 'producer', 'createdAt', 'requiredCapabilities', 'diagnostics'];

// The published schema and the structural reader share these definitions.
// Cross-field invariants and caller-specific budgets are enforced separately.
const definitions = {
  version: record({ major: component, minor: component }, ['major', 'minor']),
  manifest: record({
    ...envelope, documents: array(ref('documentEntry'), 1), assets: array(ref('assetEntry')),
  }, [...envelopeKeys, 'documents', 'assets']),
  documentEntry: record(docEntry, Object.keys(docEntry)),
  assetEntry: record(assetEntry, Object.keys(assetEntry)),
  diagnostic: record({
    severity: { const: 'warning' }, code: slug, path: pattern('^(?:/(?:[^~]|~[01])*)?', 2048, 0),
    detail: string(500),
  }, ['severity', 'code', 'path']),
  provenance: origin,
  extensions: record({
    kartochnaya: ref('kartochnayaExtension'),
    figma: ref('figmaExtension'),
  }, []),
  kartochnayaExtension: record({
    version: { const: 1 },
    origin: hintId,
    clipBaseHint: hintId,
    boundarySourceHint: hintId,
    textSha256: assetId,
    autoFontSize: bool,
  }, ['version']),
  kartochnayaRecoveryExtension: record({ version: { const: 2 }, recovery: string(1500, 1) }, ['version', 'recovery']),
  figmaExtension: record({ version: { const: 1 }, origin: hintId }, ['version']),
  document: record({
    id, name, kind: enumeration('card', 'template'), slides: array(ref('slide'), 1), ...metadata,
  }, ['id', 'name', 'kind', 'slides']),
  slide: record({
    id, name, ...dimensions, background: ref('solid'), nodes: array(ref('node')), ...metadata,
  }, ['id', 'name', 'width', 'height', 'nodes']),
  node: { oneOf: [ref('group'), ref('rect'), ref('ellipse'), ref('vector'), ref('line'), ref('textNode')] },
  group: record({
    kind: { const: 'group' }, ...common, children: array(ref('node')),
    w: false, h: false, transform: false, opacity: false, effect: false, effects: false, text: false, image: false, fill: false, gradient: false, stroke: false,
    corner: false, quadraticCorners: false, vector: false,
  }, [...commonKeys, 'children']),
  rect: record({
    kind: { const: 'rect' }, ...graphic, corner: number(0, 25_000), quadraticCorners: array(number(0, 1), 2, 2),
    children: false, text: false, vector: false,
  }, leafKeys),
  ellipse: record({
    kind: { const: 'ellipse' }, ...graphic, children: false, text: false, corner: false, quadraticCorners: false, vector: false,
  }, leafKeys),
  vector: record({
    kind: { const: 'vector' }, ...graphic, vector: ref('vectorPath'),
    corner: false, quadraticCorners: false, children: false, text: false,
  }, [...leafKeys, 'vector']),
  vectorPath: {
    ...record({ data: string(VECTOR_LIMITS.bytes, 1), winding: enumeration('EVENODD', 'NONZERO') }, ['data', 'winding']),
    additionalProperties: false,
  },
  line: record({
    kind: { const: 'line' }, ...leaf, h: { const: 0 }, stroke: ref('stroke'), markers: ref('lineMarkers'),
    fill: false, gradient: false, image: false, effect: false, effects: false, vector: false, corner: false, quadraticCorners: false, children: false, text: false,
  }, leafKeys),
  lineMarkers: {
    ...record({
      start: enumeration('none', 'arrow', 'bar', 'circle', 'diamond', 'square'),
      end: enumeration('none', 'arrow', 'bar', 'circle', 'diamond', 'square'),
      outline: bool, height: number(.01, 50_000),
    }, ['start', 'end', 'outline', 'height']),
    additionalProperties: false,
  },
  textNode: record({
    kind: { const: 'text' }, ...leaf, text: ref('text'), children: false, image: false, corner: false,
    quadraticCorners: false, vector: false, fill: false, gradient: ref('gradient'), effect: false, effects: false, stroke: false,
  }, [...leafKeys, 'text']),
  matrix: array(matrixRow, 2, 2),
  solid: record({ color: pattern('^#[a-fA-F0-9]{6}', 7), opacity: number(0, 1) }, ['color', 'opacity']),
  effect: {
    ...record({
      kind: enumeration('LAYER_BLUR', 'DROP_SHADOW', 'INNER_SHADOW'), radius: number(0, LAYER_BLUR_RADIUS_LIMIT),
      offset: array(number(-500, 500), 2, 2), opacity: number(0, 1),
      color: pattern('^#[a-fA-F0-9]{6}', 7), spread: integer(1, SHADOW_SPREAD_LIMIT),
    }, ['kind', 'radius']),
    additionalProperties: false,
  },
  gradient: {
    ...record({
      mode: enumeration('LINEAR', 'RADIAL'), opacity: number(0, 1),
      start: array(number(-1000, 1000), 2, 2), end: array(number(-1000, 1000), 2, 2),
      stops: array(ref('gradientStop'), 2, GRADIENT_STOP_LIMIT),
    }, ['mode', 'opacity', 'start', 'end', 'stops']),
    additionalProperties: false,
  },
  gradientStop: {
    ...record({ position: number(0, 1), color: pattern('^#[a-fA-F0-9]{6}', 7), opacity: number(0, 1) },
      ['position', 'color', 'opacity']),
    additionalProperties: false,
  },
  stroke: record({
    color: pattern('^#[a-fA-F0-9]{6}', 7), opacity: number(0, 1), width: number(0, 4096), join: enumeration('ROUND', 'BEVEL'),
    cap: enumeration('ROUND', 'SQUARE'),
    dash: enumeration('DASHED', 'DOTTED'), dashProfile: enumeration('SHAPE', 'VECTOR'),
  }, ['color', 'opacity', 'width']),
  image: record({
    id: assetId, mode: enumeration('FIT', 'FILL', 'CROP'), transform: ref('matrix'), opacity: number(0, 1),
  }, ['id', 'mode']),
  text: record({
    value: string(64_000), base: ref('style'), runs: array(ref('run')),
    align: enumeration('LEFT', 'CENTER', 'RIGHT', 'JUSTIFIED'), vertical: enumeration('TOP', 'CENTER', 'BOTTOM'),
    paragraphs: array(ref('listParagraph'), 1, 4000), clip: { const: true },
  }, ['value', 'base', 'runs', 'align', 'vertical']),
  listParagraph: {
    ...record({
      start: integer(0, 64_000), end: integer(1, 64_000), list: enumeration('ORDERED', 'UNORDERED'),
    }, ['start', 'end', 'list']),
    additionalProperties: false,
  },
  underline: {
    ...record({ pattern: enumeration('DOTTED', 'WAVY'), color: ref('solid'), thickness: number(.5, 32), offset: number(-32, 64) }, []),
    additionalProperties: false,
    minProperties: 1,
  },
  style: record(style, styleKeys),
  run: record({ start: integer(0, 64_000), end: integer(1, 64_000), ...style }, ['start', 'end', ...styleKeys]),
};

const modelEnvelope = record(envelope, envelopeKeys);
const patterns = new Map();

export function exchangeSchema() {
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'urn:kartochnaya:figma-exchange:schema:1.3',
    title: 'КАРТОЧНАЯ ↔ Figma Exchange v1 ZIP JSON entries',
    anyOf: [ref('manifest'), ref('document')],
    $defs: definitions,
  };
  const result = JSON.parse(JSON.stringify(schema));
  result.$defs.extensions.properties.kartochnaya = { oneOf: [ref('kartochnayaExtension'), ref('kartochnayaRecoveryExtension')] };
  return result;
}

function metadataBudget(value, path, context) {
  const bytes = stringBytes(JSON.stringify(value), path);
  cap(bytes, context.limits.metadataBytesPerObject, path, 'metadataBytesPerObject');
  cap(context.metadataBytes += bytes, context.limits.metadataBytes, path, 'metadataBytes');
  let keys = 0;
  function visit(item, depth) {
    if (item === null || typeof item !== 'object') return;
    cap(depth, context.limits.metadataDepth, path, 'metadataDepth');
    if (!Array.isArray(item)) cap(keys += Object.keys(item).length, context.limits.metadataKeys, path, 'metadataKeys');
    for (const child of Object.values(item)) visit(child, depth + 1);
  }
  visit(value, 0);
}

function objectValue(value, path) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('value.object', path);
}

function extensionFields(value, path, context) {
  objectValue(value, path);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const entry = value[key];
    const next = childPath(path, key);
    if (!hasOwn(definitions.extensions.properties, key)) {
      warn(context, 'extension.unknown', next);
      continue;
    }
    objectValue(entry, next);
    if (!Number.isSafeInteger(entry.version) || entry.version < 1) fail('extension.version', next + '/version');
    if (key === 'kartochnaya' && entry.version === 2) {
      if (typeof entry.recovery === 'string' && entry.recovery.length <= 1500) out[key] = { version: 2, recovery: entry.recovery };
      else warn(context, 'extension.recovery-invalid', next);
      continue;
    }
    if (entry.version > 1) {
      warn(context, 'extension.version-unknown', next);
      continue;
    }
    out[key] = shape(definitions.extensions.properties[key], entry, next, context);
  }
  return out;
}

function fitsCodePoints(value, max) {
  let count = 0;
  for (const character of value) {
    if (++count > max) return false;
  }
  return true;
}

function shape(schema, value, path, context) {
  if (schema === false) fail('value.unexpected-field', path);
  if (schema.$ref) {
    const key = schema.$ref.slice('#/$defs/'.length);
    if (key === 'extensions') return extensionFields(value, path, context);
    return shape(definitions[key], value, path, context);
  }
  if (schema.oneOf) {
    objectValue(value, path);
    const kind = value.kind === 'text' ? 'textNode' : value.kind;
    if (!['group', 'rect', 'ellipse', 'vector', 'line', 'textNode'].includes(kind) || value.kind === 'textNode') {
      fail('node.kind-unsupported', path + '/kind');
    }
    return shape(definitions[kind], value, path, context);
  }
  if (schema.anyOf) {
    const [automatic, legacy, ...units] = schema.anyOf;
    const branch = typeof value === 'string' ? automatic : value && typeof value === 'object' && units.length ?
      units.find(candidate => candidate.properties.unit.enum.includes(value.unit)) ?? units[0] : legacy;
    return shape(branch, value, path, context);
  }
  if (hasOwn(schema, 'const') && value !== schema.const) fail('value.constant', path);
  if (schema.enum && !schema.enum.includes(value)) fail('value.enum', path);
  switch (schema.type) {
    case 'object': {
      objectValue(value, path);
      const out = {};
      if (hasOwn(schema.properties, 'extensions')) {
        const metadata = {};
        for (const key of ['extensions', 'provenance']) {
          if (hasOwn(value, key)) metadata[key] = value[key];
        }
        if (Object.keys(metadata).length) metadataBudget(metadata, path, context);
      }
      for (const key of schema.required) {
        if (!hasOwn(value, key)) fail('value.required', childPath(path, key));
      }
      for (const [key, definition] of Object.entries(schema.properties)) {
        if (hasOwn(value, key)) out[key] = shape(definition, value[key], childPath(path, key), context);
        else if (definition && hasOwn(definition, 'default')) out[key] = definition.default;
      }
      for (const key of Object.keys(value).sort()) {
        if (!hasOwn(schema.properties, key)) {
          const at = childPath(path, key);
          if (schema.additionalProperties === false) fail('value.unexpected-field', at);
          warn(context, 'field.unknown', at);
        }
      }
      return out;
    }
    case 'array':
      if (!Array.isArray(value) || value.length < schema.minItems || value.length > (schema.maxItems ?? Infinity)) {
        fail('value.array', path);
      }
      return value.map((entry, index) => shape(schema.items, entry, childPath(path, index), context));
    case 'string': {
      if (typeof value !== 'string' || value.length < schema.minLength ||
          (value.length > schema.maxLength && !fitsCodePoints(value, schema.maxLength))) fail('value.string', path);
      if (schema.pattern) {
        if (!patterns.has(schema.pattern)) patterns.set(schema.pattern, new RegExp(schema.pattern, 'u'));
        if (!patterns.get(schema.pattern).test(value)) fail('value.pattern', path);
      }
      return path.endsWith('/color') ? value.toLowerCase() : value;
    }
    case 'integer':
    case 'number':
      if (!Number.isFinite(value) || value < schema.minimum || value > schema.maximum ||
          (schema.type === 'integer' && !Number.isInteger(value))) fail('value.number', path);
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') fail('value.boolean', path);
      return value;
    default:
      return value;
  }
}

export function readShape(kind, value, path, context) {
  return shape(kind === 'envelope' ? modelEnvelope : definitions[kind], value, path, context);
}

export function checkEnvelope(envelope, context) {
  const { version, minReader, createdAt, requiredCapabilities, diagnostics } = envelope;
  if (version.major !== EXCHANGE_VERSION.major || minReader.major !== version.major ||
      minReader.minor > version.minor || minReader.minor > ADVANCED_VERSION.minor) fail('version.unsupported', '/version');
  if (version.minor > ADVANCED_VERSION.minor) warn(context, 'version.minor-forward', '/version');
  const date = new Date(createdAt);
  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== createdAt) fail('value.timestamp', '/createdAt');
  const seen = new Set();
  for (const [index, capability] of requiredCapabilities.entries()) {
    const path = '/requiredCapabilities/' + index;
    if (!CAPABILITIES.has(capability)) fail('capability.unsupported', path);
    if (seen.has(capability)) fail('capability.duplicate', path);
    seen.add(capability);
  }
  const profile = profileVersion(seen);
  if (minReader.minor < profile.minor) fail('capability.version', '/requiredCapabilities');
  if (minReader.minor > profile.minor) fail('version.unsupported', '/version');
  context.capabilities = seen;
  context.profileMinor = minReader.minor;
  context.usedProfileCapabilities = new Set();
  requiredCapabilities.sort();
  cap(diagnostics.length + context.warnings.length, context.limits.diagnostics, '/diagnostics', 'diagnostics');
}
