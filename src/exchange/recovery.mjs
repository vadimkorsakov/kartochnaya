import { EXCHANGE_LIMITS, utf8Encode } from './data.mjs';
import { sha256Hex } from './sha256.mjs';
import { sameLineHeight } from '../model/line-height.mjs';

export const RECOVERY_FIELDS = Object.freeze(['shape', 'autoFit', 'typography', 'baseline', 'textCase', 'paragraphs', 'legacyLineHeight']);
const maxRecovery = 1500;
const maxFingerprintBytes = 512 * 1024;
const hashPattern = /^[a-f0-9]{64}$/;
const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const keys = (value, allowed) => record(value) && Object.keys(value).every(key => allowed.includes(key));
const finite = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

function shapePayload(value) {
  return keys(value, ['catalogue', 'w', 'h', 'corner', 'box', 'winding', 'roundable']) &&
    typeof value.catalogue === 'string' && /^[a-z][a-z0-9]{0,40}$/.test(value.catalogue) &&
    finite(value.w, .01, 50_000) && finite(value.h, .01, 50_000) &&
    finite(value.corner, 0, 25_000) && typeof value.roundable === 'boolean' &&
    ['nonzero', 'evenodd'].includes(value.winding) &&
    (value.box === undefined || keys(value.box, ['x', 'y', 'w', 'h']) &&
      finite(value.box.x, -1000, 1000) && finite(value.box.y, -1000, 1000) &&
      finite(value.box.w, .01, 2000) && finite(value.box.h, .01, 2000));
}

const textCases = ['original', 'upper', 'lower', 'title', 'sentence'];
const baselines = ['normal', 'super', 'sub'];
const typographyFlags = ['quotes', 'nestedQuotes', 'emDash', 'minus', 'multiply', 'marks', 'fractions', 'nbsp', 'timeColon'];
const nbspFlags = ['shortWords', 'particles', 'units', 'initials', 'dates', 'designations', 'dash'];
const flags = (value, allowed) => keys(value, allowed) && Object.values(value).every(flag => typeof flag === 'boolean');
const offset = value => Number.isSafeInteger(value) && finite(value, 0, 64_000);
const rangeList = (value, allowed) => Array.isArray(value) && value.length > 0 && value.length <= 32 &&
  value.every(entry => Array.isArray(entry) && entry.length === 3 && offset(entry[0]) && offset(entry[1]) &&
    entry[1] > entry[0] && allowed.includes(entry[2]));
const paragraphFields = ['listKind', 'listMarker', 'listCounterStyle', 'listStart', 'listIndent', 'listGap',
  'listItemSpacing', 'listMarkerScale', 'listMarkerColor', 'listMarkerOpacity'];
const paragraphStyle = value => keys(value, paragraphFields) && Object.values(value).every(part =>
  finite(part, 0, 999999) || typeof part === 'string' && part.length <= 48);
const paragraphList = value => Array.isArray(value) && value.length > 0 && value.length <= 32 &&
  value.every(entry => keys(entry, ['start', 'style']) && offset(entry.start) && paragraphStyle(entry.style));

function validPayload(key, value) {
  if (key === 'shape') return shapePayload(value);
  if (key === 'typography') return keys(value, ['enabled', 'rules', 'nbspRules']) && value.enabled === true &&
    flags(value.rules, typographyFlags) && flags(value.nbspRules, nbspFlags);
  if (key === 'baseline') return rangeList(value, baselines);
  if (key === 'textCase') return rangeList(value, textCases);
  if (key === 'paragraphs') return paragraphList(value);
  return (key === 'autoFit' || key === 'legacyLineHeight') && value === true;
}

export function readRecoveryEntries(data) {
  if (typeof data !== 'string' || data.length > maxRecovery) return {};
  try {
    const entries = JSON.parse(data);
    if (!record(entries)) return {};
    return Object.fromEntries(RECOVERY_FIELDS.flatMap(key => {
      const entry = entries[key];
      return keys(entry, ['guard', 'value']) && typeof entry.guard === 'string' && hashPattern.test(entry.guard) &&
        validPayload(key, entry.value) ? [[key, entry]] : [];
    }));
  } catch {
    return {};
  }
}

export function recoveryFingerprint(projection) {
  if (projection === undefined) return;
  try {
    const json = JSON.stringify(projection, (_key, value) => record(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
    return sha256Hex(utf8Encode(json, '', maxFingerprintBytes, 'metadataBytes'));
  } catch {
    return undefined;
  }
}

// Paint changes can split style runs. Only retain boundaries where layout changes.
export function metricRuns(value, ranges) {
  const result = [];
  for (const { start, end, font, size, lineHeight, letterSpacing, textCase } of ranges) {
    if (start >= end) continue;
    const style = [font.family, font.style, size, lineHeight, letterSpacing, textCase ?? 'ORIGINAL'];
    const previous = result.at(-1);
    if (previous?.[1] === start && style.every((part, i) => sameLineHeight(part, previous[2][i]))) previous[1] = end;
    else result.push([start, end, style]);
  }
  if (!value.length) return [];
  return result;
}

function textMetrics(text) {
  const ranges = [];
  let start = 0;
  for (const run of text.runs) {
    if (start < run.start) ranges.push({ ...text.base, start, end: run.start });
    ranges.push(run);
    start = run.end;
  }
  if (start < text.value.length) ranges.push({ ...text.base, start, end: text.value.length });
  return metricRuns(text.value, ranges);
}

function packetFacet(node, key) {
  if (key === 'shape' && ['rect', 'ellipse', 'vector', 'line'].includes(node.kind)) {
    return [node.kind, node.w, node.h, node.corner, node.quadraticCorners, node.vector, node.markers];
  }
  if (node.kind !== 'text' || !node.text.value.length) return;
  const { text } = node;
  if (key === 'autoFit') {
    return [node.w, node.h, text.value, textMetrics(text), text.align, text.vertical, Boolean(text.clip), text.paragraphs ?? []];
  }
  if (key === 'paragraphs') return [text.value, text.paragraphs ?? []];
  if (key === 'typography' || key === 'baseline' || key === 'textCase') return [text.value, textMetrics(text)];
}

function packetGuard(node, key, value) {
  const projection = packetFacet(node, key);
  if (projection !== undefined) return recoveryFingerprint([projection, value]);
}

export function packetRecovery(node) {
  const metadata = node.extensions?.kartochnaya;
  if (metadata?.version !== 2) return {};
  return Object.fromEntries(Object.entries(readRecoveryEntries(metadata.recovery)).flatMap(([key, { guard, value }]) =>
    packetGuard(node, key, value) === guard ? [[key, value]] : []));
}

export function recoveryWriter() {
  let total = 0;
  return (node, values) => {
    const entries = {};
    for (const key of RECOVERY_FIELDS) {
      if (!validPayload(key, values[key])) continue;
      const guard = packetGuard(node, key, values[key]);
      if (guard) {
        entries[key] = { guard, value: values[key] };
        if (JSON.stringify(entries).length > maxRecovery) delete entries[key];
      }
    }
    if (!Object.keys(entries).length) return [];
    const recovery = JSON.stringify(entries);
    if (recovery.length > maxRecovery) return [];
    const extensions = { kartochnaya: { version: 2, recovery } };
    const size = utf8Encode(JSON.stringify({ extensions })).length;
    if (size > EXCHANGE_LIMITS.metadataBytesPerObject || total + size > EXCHANGE_LIMITS.metadataBytes * .75) return [];
    node.extensions = extensions;
    total += size;
    return Object.keys(entries);
  };
}
