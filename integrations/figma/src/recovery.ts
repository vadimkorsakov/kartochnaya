import { EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
import { metricRuns, RECOVERY_FIELDS, recoveryFingerprint, readRecoveryEntries } from '../../../src/exchange/recovery.mjs';
import { markerHint } from './marked-line.ts';
import { readLists } from './lists.ts';
import { clipChild } from './text-box.ts';
import { VECTOR_LIMITS } from '../../../src/exchange/vector-path.mjs';

const KEY = 'kartofx-recovery-v1';
const MAX_METADATA = 1500;

function nativeShape(node: SceneNode) {
  switch (node.type) {
    case 'VECTOR': {
      const network = node.vectorNetwork;
      if (network.vertices.length > VECTOR_LIMITS.commands || network.segments.length > VECTOR_LIMITS.commands ||
          (network.regions?.length ?? 0) > VECTOR_LIMITS.commands) return;
      return [node.type, node.width, node.height, network.vertices, network.segments,
        network.regions?.map(({ windingRule, loops }) => ({ windingRule, loops }))];
    }
    case 'RECTANGLE':
      return [node.type, node.width, node.height, node.topLeftRadius, node.topRightRadius,
        node.bottomLeftRadius, node.bottomRightRadius, node.cornerSmoothing, node.cornerRadius];
    case 'ELLIPSE':
      return [node.type, node.width, node.height, node.arcData];
    case 'GROUP': {
      const markers = markerHint(node);
      const shaft = node.children[0];
      if (markers && shaft?.type === 'LINE') return ['marked-line', shaft.width, markers];
      return;
    }
    case 'LINE':
      return [node.type, node.width, node.height];
  }
}

function nativeText(api: PluginAPI, node: SceneNode) {
  const text = node.type === 'FRAME' ? clipChild(node, '') : node.type === 'TEXT' ? node : undefined;
  if (!text || !text.characters.length || text.characters.length > EXCHANGE_LIMITS.textUnitsPerLayer) return;
  const segments = text.getStyledTextSegments(['fontName', 'fontSize', 'lineHeight', 'letterSpacing', 'textCase']);
  if (segments.length > EXCHANGE_LIMITS.runsPerLayer) return;
  const runs = metricRuns(text.characters, segments.map(segment => ({
    ...segment, font: segment.fontName, size: segment.fontSize,
    lineHeight: JSON.stringify(segment.lineHeight), letterSpacing: JSON.stringify(segment.letterSpacing),
  })));
  return [node.type, node.width, node.height, text.width, text.height, text.characters, runs, text.textAutoResize,
    text.textAlignHorizontal, text.textAlignVertical, text.paragraphSpacing, text.paragraphIndent, text.listSpacing,
    readLists(api, text, '')];
}

function dependency(api: PluginAPI, node: SceneNode, key: typeof RECOVERY_FIELDS[number]) {
  return key === 'shape' ? nativeShape(node) : nativeText(api, node);
}

export function nativeRecoveryWriter(api: PluginAPI) {
  let total = 0;
  return (node: SceneNode, values: Record<string, unknown>) => {
    try {
      const entries = Object.fromEntries(RECOVERY_FIELDS.flatMap(key => {
        if (values[key] === undefined) return [];
        const guard = recoveryFingerprint(dependency(api, node, key));
        return guard ? [[key, { guard, value: values[key] }]] : [];
      }));
      if (!Object.keys(entries).length) return false;
      const data = JSON.stringify(entries);
      if (data.length > MAX_METADATA || total + data.length > EXCHANGE_LIMITS.metadataBytes * .75) return false;
      node.setPluginData(KEY, data);
      total += data.length;
      return true;
    } catch {
      return false;
    }
  };
}

export function recoverNative(api: PluginAPI, node: SceneNode) {
  try {
    const entries = readRecoveryEntries(node.getPluginData(KEY));
    return Object.fromEntries(Object.entries(entries).flatMap(([key, { guard, value }]) => {
      try {
        return recoveryFingerprint(dependency(api, node, key as typeof RECOVERY_FIELDS[number])) === guard ? [[key, value]] : [];
      } catch {
        return [];
      }
    }));
  } catch {
    return {};
  }
}
