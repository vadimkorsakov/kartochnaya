import { EXCHANGE_FORMAT, EXCHANGE_VERSION, TYPOGRAPHY_VERSION, GRAPHICS_VERSION, ADVANCED_VERSION, checkEnvelope, readShape } from './contract.mjs';
import {
  byteView, cap, contextFor, fail, limitsFor, parseJson, utf8Encode,
} from './data.mjs';
import { checkDocuments, inputAssets, inputParts, readAsset } from './model.mjs';
import { checkedPayload, inspectZip, sha256Hex, writeZip } from './zip.mjs';

export { EXCHANGE_FORMAT, EXCHANGE_VERSION, TYPOGRAPHY_VERSION, GRAPHICS_VERSION, ADVANCED_VERSION, exchangeSchema, typographyEnvelope } from './contract.mjs';
export { EXCHANGE_LIMITS, ExchangeError } from './data.mjs';

function finish(envelope, { documents, assets, usage }, context) {
  cap(envelope.diagnostics.length + context.warnings.length, context.limits.diagnostics, '/diagnostics', 'diagnostics');
  return { value: { ...envelope, documents, assets }, warnings: context.warnings, usage };
}

function normalize(input, context, stagedAssets = undefined) {
  const { envelope, documents, assets } = inputParts(input, context, stagedAssets !== undefined);
  if (envelope.format !== EXCHANGE_FORMAT) fail('version.format', '/format');
  const header = readShape('envelope', envelope, '', context);
  checkEnvelope(header, context);
  const resources = stagedAssets ?? inputAssets(assets, context);
  return finish(header, checkDocuments(documents, resources, context, false), context);
}

export function normalizeExchange(input, { limits } = {}) {
  return normalize(input, contextFor(limitsFor(limits)));
}

export function validateExchange(input, options) {
  const { warnings, usage } = normalizeExchange(input, options);
  return { warnings, usage };
}

function countJson(value, path, context, depth = 0) {
  const { limits, json } = context;
  cap(++json.values, limits.jsonValues, path, 'jsonValues');
  cap(depth, limits.jsonDepth, path, 'jsonDepth');
  if (value === null || typeof value !== 'object') return;
  if (!Array.isArray(value)) cap(Object.keys(value).length, limits.objectKeys, path, 'objectKeys');
  for (const child of Object.values(value)) countJson(child, path, context, depth + 1);
}

function writeJson(value, path, max, name, context) {
  countJson(value, path, context);
  const remaining = context.limits.jsonBytes - context.json.bytes;
  const bytes = utf8Encode(JSON.stringify(value), path, Math.min(remaining, max), remaining < max ? 'jsonBytes' : name);
  context.json.bytes += bytes.length;
  return bytes;
}

export function encodeExchange(input, { limits: overrides } = {}) {
  const limits = limitsFor(overrides);
  return writeExchange(normalize(input, contextFor(limits)), contextFor(limits));
}

// The operation owns the bytes readAsset copies into this private map. Callers
// get the computed ID and descriptors, with no reference to the stored bytes.
export function createExchangeEncoder({ limits: overrides, hashStats } = {}) {
  const limits = limitsFor(overrides);
  const resources = new Map();
  let total = 0;
  return {
    addAsset(bytes, path = '/assets') {
      const previous = resources.size;
      const { id, codec, mime, width, height, bytes: owned } = readAsset({ bytes }, contextFor(limits, hashStats), path, resources);
      const added = resources.size !== previous;
      if (added && (resources.size > limits.assets || total + owned.length > limits.totalAssetBytes)) {
        resources.delete(id);
        cap(previous + 1, limits.assets, path, 'assets');
        cap(total + owned.length, limits.totalAssetBytes, path, 'totalAssetBytes');
      }
      if (added) total += owned.length;
      return { id, codec, mime, width, height, added };
    },
    encode(input) {
      return writeExchange(normalize(input, contextFor(limits, hashStats), resources), contextFor(limits, hashStats));
    },
  };
}

function writeExchange({ value, warnings, usage }, context) {
  const { limits, hashStats } = context;
  const { documents, assets, ...envelope } = value;
  const entries = new Map([['manifest.json', null]]);
  const writtenVersion = [EXCHANGE_VERSION, TYPOGRAPHY_VERSION, GRAPHICS_VERSION, ADVANCED_VERSION][envelope.minReader.minor];
  const manifest = {
    ...envelope,
    version: { ...writtenVersion },
    minReader: { ...writtenVersion },
    documents: documents.map((document, index) => {
      const path = 'documents/d' + String(index + 1).padStart(4, '0') + '.json';
      const bytes = writeJson(document, '/documents/' + index, limits.documentBytes, 'documentBytes', context);
      entries.set(path, bytes);
      return { path, bytes: bytes.length, sha256: sha256Hex(bytes, hashStats, 'encode-document') };
    }),
    assets: assets.map(({ id, codec, mime, width, height, bytes }) => {
      const path = 'assets/' + id + '.' + codec;
      entries.set(path, bytes);
      return { path, bytes: bytes.length, sha256: id, mime, codec, width, height };
    }),
  };
  entries.set('manifest.json', writeJson(manifest, '/manifest', limits.manifestBytes, 'manifestBytes', context));
  return { bytes: writeZip(entries, limits), manifest, warnings, usage };
}

function checkInventory(documents, assets, entries, limits) {
  if (1 + documents.length + assets.length !== entries.size) fail('zip.entry-set', '/manifest');
  cap(documents.length, limits.documents, '/manifest/documents', 'documents');
  cap(assets.length, limits.assets, '/manifest/assets', 'assets');
  const paths = new Set(['manifest.json']);
  for (const [index, descriptor] of [...documents, ...assets].entries()) {
    const { path, bytes } = descriptor;
    const asset = index >= documents.length;
    const at = '/manifest/' + (asset ? 'assets/' + (index - documents.length) : 'documents/' + index);
    if (paths.has(path)) fail('zip.duplicate-path', at + '/path');
    paths.add(path);
    if (!entries.has(path)) fail('zip.entry-set', at + '/path');
    if (entries.get(path).bytes.length !== bytes) fail('zip.manifest-size', at + '/bytes');
    if (asset && path !== 'assets/' + descriptor.sha256 + '.' + descriptor.codec) fail('image.asset-path', at + '/path');
  }
}

export function decodeExchange(input, { limits: overrides, hashStats } = {}) {
  const limits = limitsFor(overrides);
  const bytes = byteView(input, '/zip', limits.archiveBytes, 'archiveBytes');
  const entries = inspectZip(bytes, limits);
  const context = contextFor(limits, hashStats);
  const raw = parseJson(checkedPayload(entries.get('manifest.json')), '/manifest', context);
  if (raw?.format !== EXCHANGE_FORMAT) fail('version.format', '/format');
  const manifest = readShape('manifest', raw, '/manifest', context);
  const { documents, assets, ...envelope } = manifest;
  checkEnvelope(envelope, context);
  checkInventory(documents, assets, entries, limits);

  const payloads = documents.map(({ path, sha256 }, index) =>
    parseJson(checkedPayload(entries.get(path), sha256, hashStats, 'zip-document'), '/documents/' + index, context));
  const resources = new Map();
  for (const [index, descriptor] of assets.entries()) {
    const { path, sha256, mime, codec, width, height } = descriptor;
    const address = '/assets/' + index;
    if (resources.has(sha256)) fail('image.duplicate-asset', address);
    const payload = checkedPayload(entries.get(path), sha256, hashStats, 'zip-asset');
    readAsset({ bytes: payload, mime, codec, width, height }, context, address, resources, sha256);
  }
  return {
    ...finish(envelope, checkDocuments(payloads, resources, context, true), context),
    manifest,
  };
}
