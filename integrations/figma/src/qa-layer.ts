import { cropFields } from '../../../src/exchange/image-crop.mjs';
import { reprojectImageMatrix } from './export.ts';
import { activeEffects, hasVisibleEffects, readEffects, supportsEffects } from './effects.ts';
import { asDiagnostic, GateError, inverse, multiply, normalizeRigid, type Diagnostic, type Matrix, type Shape } from './model.ts';
import { readStroke } from './stroke.ts';
import {
  readArcEllipse, readBooleanOperation, readFillGeometryPaths, readParametricVector, readVectorShape, type VectorBox,
} from './vector.ts';

const MAX_REPORT_CHARS = 24_000;

function activeVisiblePaints(paints: readonly Paint[] | PluginAPI['mixed'] | undefined): Paint[] | undefined {
  if (!paints || typeof paints === 'symbol' || !Array.isArray(paints)) return undefined;
  const visible = paints.filter(p => p.visible !== false);
  if (visible.length > 1) return visible.filter(p => (p.opacity ?? 1) !== 0);
  return visible;
}

function zeroNoiseFilters(filters: ImageFilters | undefined): boolean {
  if (!filters) return true;
  return Object.values(filters).every(value => !value || Math.abs(value) < 1e-6);
}

function isClosedVectorNetwork(node: VectorNode): boolean {
  const { vertices, segments } = node.vectorNetwork;
  if (!segments.length) return false;
  const degree = new Int32Array(vertices.length);
  for (const edge of segments) {
    if (!Number.isInteger(edge.start) || !Number.isInteger(edge.end) ||
        edge.start < 0 || edge.start >= vertices.length ||
        edge.end < 0 || edge.end >= vertices.length) return false;
    degree[edge.start]++;
    degree[edge.end]++;
  }
  let hasAny = false;
  for (let i = 0; i < degree.length; i++) {
    if (degree[i] === 0) continue;
    hasAny = true;
    if (degree[i] < 2) return false;
  }
  return hasAny;
}

function enclosingRootFrame(node: SceneNode): FrameNode | undefined {
  let root: FrameNode | undefined;
  let cur: BaseNode | null = node.parent;
  for (let steps = 0; cur && steps < 1024; steps++) {
    if (cur.type === 'PAGE' || cur.type === 'DOCUMENT') break;
    if (cur.type === 'FRAME') root = cur;
    cur = cur.parent;
  }
  return root;
}

function safe<T>(fn: () => T, fallback: T): T {
  try { return fn(); }
  catch { return fallback; }
}

function roundNum(value: unknown): unknown {
  if (typeof value === 'symbol') return 'MIXED';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    return Math.round(value * 1e6) / 1e6;
  }
  return value;
}

function cleanMatrix(matrix: unknown): unknown {
  if (!Array.isArray(matrix)) return matrix ?? null;
  return matrix.map(row => Array.isArray(row) ? row.map(roundNum) : row);
}

function cleanRect(rect: unknown): unknown {
  if (!rect || typeof rect !== 'object') return null;
  const r = rect as { x?: number; y?: number; width?: number; height?: number };
  return { x: roundNum(r.x), y: roundNum(r.y), width: roundNum(r.width), height: roundNum(r.height) };
}

function truncatePathData(data: string, limit: number): { data: string; length: number; truncated: boolean } {
  if (data.length <= limit) return { data, length: data.length, truncated: false };
  return { data: data.slice(0, limit) + '…', length: data.length, truncated: true };
}

function summarizeVectorPaths(paths: VectorPaths | undefined, maxEntries: number, maxChars: number) {
  if (!Array.isArray(paths)) return null;
  const entries = paths.slice(0, maxEntries).map(entry => {
    const truncated = typeof entry?.data === 'string'
      ? truncatePathData(entry.data, maxChars)
      : { data: '', length: 0, truncated: false };
    return {
      windingRule: entry?.windingRule ?? null,
      length: truncated.length,
      data: truncated.data,
      ...(truncated.truncated && { truncated: true }),
    };
  });
  return {
    count: paths.length,
    ...(paths.length > maxEntries && { truncated: true }),
    entries,
  };
}

function sanitizePaint(paint: Paint): Record<string, unknown> {
  const base: Record<string, unknown> = {
    type: paint.type,
    visible: paint.visible !== false,
    opacity: roundNum(paint.opacity ?? 1),
    blendMode: paint.blendMode ?? 'NORMAL',
  };
  if (paint.type === 'SOLID') {
    base.color = { r: roundNum(paint.color.r), g: roundNum(paint.color.g), b: roundNum(paint.color.b) };
  } else if (paint.type === 'IMAGE') {
    base.scaleMode = paint.scaleMode;
    base.rotation = roundNum(paint.rotation ?? 0);
    base.hasImageHash = Boolean(paint.imageHash);
    if (paint.imageHash) base.imageHashPrefix = paint.imageHash.slice(0, 12);
    if (paint.imageTransform) base.imageTransform = cleanMatrix(paint.imageTransform);
    if (paint.scalingFactor !== undefined) base.scalingFactor = roundNum(paint.scalingFactor);
    if (paint.filters) base.filters = paint.filters;
  } else if ('gradientStops' in paint) {
    base.gradientTransform = cleanMatrix(paint.gradientTransform);
    base.stopCount = paint.gradientStops.length;
  }
  return base;
}

function sanitizePaints(paints: readonly Paint[] | PluginAPI['mixed'] | undefined, maxItems = 16): unknown {
  if (paints === undefined) return null;
  if (typeof paints === 'symbol') return 'MIXED';
  if (!Array.isArray(paints)) return null;
  return {
    count: paints.length,
    ...(paints.length > maxItems && { truncated: true }),
    items: paints.slice(0, maxItems).map(sanitizePaint),
  };
}

function sanitizeVectorNetwork(network: VectorNetwork, maxVertices: number, maxSegments: number, maxRegions: number) {
  const regions = network.regions ?? [];
  return {
    vertexCount: network.vertices.length,
    segmentCount: network.segments.length,
    regionCount: regions.length,
    truncated: network.vertices.length > maxVertices || network.segments.length > maxSegments || regions.length > maxRegions,
    vertices: network.vertices.slice(0, maxVertices).map(v => ({
      x: roundNum(v.x),
      y: roundNum(v.y),
      ...(v.cornerRadius ? { cornerRadius: roundNum(v.cornerRadius) } : {}),
      ...(v.strokeCap ? { strokeCap: v.strokeCap } : {}),
      ...(v.strokeJoin ? { strokeJoin: v.strokeJoin } : {}),
    })),
    segments: network.segments.slice(0, maxSegments).map(s => ({
      start: s.start,
      end: s.end,
      ...(s.tangentStart && (s.tangentStart.x || s.tangentStart.y)
        ? { tangentStart: { x: roundNum(s.tangentStart.x), y: roundNum(s.tangentStart.y) } }
        : {}),
      ...(s.tangentEnd && (s.tangentEnd.x || s.tangentEnd.y)
        ? { tangentEnd: { x: roundNum(s.tangentEnd.x), y: roundNum(s.tangentEnd.y) } }
        : {}),
    })),
    regions: regions.slice(0, maxRegions).map(r => ({
      windingRule: r.windingRule,
      loopCount: r.loops.length,
      loops: r.loops.slice(0, 16).map(loop => loop.slice(0, 64)),
      ...(r.fillStyleId ? { fillStyleId: r.fillStyleId } : {}),
      ...(r.fills ? { fills: sanitizePaints(r.fills, 8) } : {}),
    })),
  };
}

export async function inspectSelectedLayer(api: PluginAPI): Promise<string> {
  const selection = api.currentPage.selection;
  if (selection.length !== 1) throw new GateError('dev.layer-selection');
  const node = selection[0];

  const parent = node.parent;
  const parentChildren = parent && 'children' in parent ? parent.children : undefined;
  const indexInParent = parentChildren ? parentChildren.indexOf(node) : -1;
  const previousSibling = indexInParent > 0 && parentChildren ? parentChildren[indexInParent - 1] : undefined;

  const visibleFills = 'fills' in node ? activeVisiblePaints(node.fills) : undefined;
  const hasPaint = 'fills' in node && typeof node.fills === 'symbol'
    ? true
    : Boolean(visibleFills && visibleFills.length > 0);
  const visibleStrokes = ('strokes' in node ? activeVisiblePaints(node.strokes) : undefined) ?? [];
  const hasStroke = visibleStrokes.length > 0 &&
    !('strokeWeight' in node && typeof node.strokeWeight === 'number' && node.strokeWeight === 0);

  // Classify vector/shape geometry read-only
  let geometryClassification: Record<string, unknown> = { supported: false };
  let resolvedBox: VectorBox | undefined;
  let resolvedVector: Shape['vector'] | undefined;
  const blockers: Diagnostic[] = [];

  if ('blendMode' in node && node.blendMode !== 'NORMAL' && node.blendMode !== 'PASS_THROUGH') {
    blockers.push({ code: 'export.blend', path: '/blendMode', detail: node.blendMode, layerName: node.name });
  }
  if ('isMask' in node && node.isMask) {
    blockers.push({ code: 'export.mask', path: '/isMask', layerName: node.name });
  }
  const relTransform = safe(() => node.relativeTransform, undefined);
  const absTransform = safe(() => node.absoluteTransform, undefined);
  const rootFrame = enclosingRootFrame(node);
  const rootAbs = rootFrame ? safe(() => rootFrame.absoluteTransform, undefined) : undefined;
  let canvasTransform: Matrix | undefined;
  if (absTransform && rootAbs) {
    try { canvasTransform = multiply(inverse(rootAbs as Matrix), absTransform as Matrix); }
    catch { canvasTransform = undefined; }
  } else if (relTransform) {
    canvasTransform = relTransform as Matrix;
  }
  if (canvasTransform && !normalizeRigid(canvasTransform, node.width, node.height)) {
    blockers.push({ code: 'export.affine', path: '/transform', detail: 'non-rigid transform', layerName: node.name });
  }
  if (visibleFills && visibleFills.length > 1) {
    if (visibleFills.some(p => p.blendMode && p.blendMode !== 'NORMAL')) {
      blockers.push({ code: 'export.unsupported', path: '/fills', detail: 'paint stack or blend', layerName: node.name });
    } else if (('opacity' in node && node.opacity !== 1) || hasVisibleEffects(node)) {
      blockers.push({ code: 'export.unsupported', path: '/fills', detail: 'paint stack requires opaque layer without effects', layerName: node.name });
    }
  }

  let parsedStroke: Shape['stroke'] | undefined;
  if (hasStroke && 'strokes' in node) {
    try {
      const sPaint = visibleStrokes.length === 1 && visibleStrokes[0].type === 'SOLID' ? visibleStrokes[0] : undefined;
      if (!sPaint) throw new GateError('export.stroke', '/strokes', 'non-solid or stacked stroke');
      const closedForStroke = node.type === 'VECTOR' ? isClosedVectorNetwork(node) : node.type !== 'LINE';
      parsedStroke = readStroke(
        node as GeometryMixin,
        { color: '#000000', opacity: sPaint.opacity ?? 1 },
        '/strokes',
        node.type === 'RECTANGLE' || node.type === 'ELLIPSE' || node.type === 'FRAME',
        closedForStroke,
      );
    } catch (error) {
      blockers.push(asDiagnostic(error));
    }
  }

  if (node.type === 'VECTOR') {
    try {
      const canSplit = node.opacity === 1 && !hasVisibleEffects(node);
      const res = readVectorShape(
        node,
        hasPaint,
        Boolean(parsedStroke),
        parsedStroke ? (typeof node.strokeCap === 'symbol' ? 'NONE' : (node.strokeCap ?? 'NONE')) : 'NONE',
        parsedStroke ? (node.strokeJoin ?? 'MITER') : 'MITER',
        canSplit,
        '/vector',
        !hasVisibleEffects(node),
        Boolean(parsedStroke?.dash),
      );
      if (res.kind === 'vector') {
        resolvedBox = res.box;
        resolvedVector = res.vector;
        geometryClassification = {
          ok: true,
          kind: res.kind,
          source: res.source ?? null,
          closed: res.closed,
          dropFill: Boolean(res.dropFill),
          winding: res.vector.winding,
          box: { x: roundNum(res.box.x), y: roundNum(res.box.y), w: roundNum(res.box.w), h: roundNum(res.box.h) },
          pathLength: res.vector.data.length,
        };
      } else if (res.kind === 'group') {
        const fillPart = res.parts.find(p => p.hasFill);
        if (fillPart) {
          resolvedBox = fillPart.box;
          resolvedVector = fillPart.vector;
        }
        geometryClassification = {
          ok: true,
          kind: res.kind,
          source: res.source ?? null,
          partCount: res.parts.length,
          parts: res.parts.slice(0, 8).map(p => ({
            hasFill: p.hasFill,
            hasStroke: p.hasStroke,
            closed: p.closed,
            winding: p.vector.winding,
            box: { x: roundNum(p.box.x), y: roundNum(p.box.y), w: roundNum(p.box.w), h: roundNum(p.box.h) },
          })),
        };
      } else {
        geometryClassification = {
          ok: true,
          kind: res.kind,
          source: res.source ?? null,
          w: roundNum(res.w),
          dropFill: Boolean(res.dropFill),
        };
      }
    } catch (error) {
      const diag = asDiagnostic(error);
      blockers.push(diag);
      geometryClassification = { ok: false, error: diag };
    }
  } else if (node.type === 'BOOLEAN_OPERATION') {
    try {
      const res = readBooleanOperation(node, '/vector');
      resolvedBox = res.box;
      resolvedVector = res.vector;
      geometryClassification = {
        ok: true, kind: 'vector', source: 'fillGeometry', winding: res.vector.winding,
        box: { x: roundNum(res.box.x), y: roundNum(res.box.y), w: roundNum(res.box.w), h: roundNum(res.box.h) },
      };
    } catch (error) {
      const diag = asDiagnostic(error);
      blockers.push(diag);
      geometryClassification = { ok: false, error: diag };
    }
  } else if (node.type === 'POLYGON' || node.type === 'STAR') {
    try {
      const res = readParametricVector(node, '/vector');
      resolvedBox = { x: res.dx, y: res.dy, w: res.w, h: res.h };
      resolvedVector = res.vector;
      geometryClassification = {
        ok: true, kind: 'vector', source: 'parametric', winding: res.vector.winding,
        box: { x: roundNum(res.dx), y: roundNum(res.dy), w: roundNum(res.w), h: roundNum(res.h) },
      };
    } catch (error) {
      const diag = asDiagnostic(error);
      blockers.push(diag);
      geometryClassification = { ok: false, error: diag };
    }
  } else if (node.type === 'ELLIPSE') {
    try {
      const arc = node.arcData;
      if (arc.innerRadius || arc.endingAngle - arc.startingAngle < 2 * Math.PI - 1e-5) {
        const res = readArcEllipse(node, '/arc');
        resolvedBox = res.box;
        resolvedVector = res.vector;
        geometryClassification = {
          ok: true, kind: 'vector', source: 'arcEllipse', winding: res.vector.winding,
          box: { x: roundNum(res.box.x), y: roundNum(res.box.y), w: roundNum(res.box.w), h: roundNum(res.box.h) },
        };
      } else {
        geometryClassification = { ok: true, kind: 'ellipse', source: 'primitive' };
      }
    } catch (error) {
      const diag = asDiagnostic(error);
      blockers.push(diag);
      geometryClassification = { ok: false, error: diag };
    }
  } else {
    const fg = readFillGeometryPaths(node as SceneNode & { fillGeometry?: VectorPaths }, '/fillGeometry');
    geometryClassification = {
      ok: true,
      kind: node.type,
      hasReadableFillGeometry: Boolean(fg),
    };
  }

  // Inspect ImagePaint metadata & crop projection read-only (NEVER reads image bytes!)
  const imageDiagnostics: Record<string, unknown>[] = [];
  if (visibleFills) {
    for (let i = 0; i < visibleFills.length && imageDiagnostics.length < 8; i++) {
      const p = visibleFills[i];
      if (p.type !== 'IMAGE') continue;
      let sourceSize: { width: number; height: number } | null = null;
      if (p.imageHash) {
        const img = api.getImageByHash(p.imageHash);
        if (img) {
          try { sourceSize = await img.getSizeAsync(); }
          catch { sourceSize = null; }
        } else {
          blockers.push({ code: 'export.image-missing', path: '/fills/' + i, layerName: node.name });
        }
      } else {
        blockers.push({ code: 'export.image-missing', path: '/fills/' + i, layerName: node.name });
      }
      let cropCheck: Record<string, unknown> = { mode: p.scaleMode };
      if (sourceSize && (p.scaleMode === 'FILL' || p.scaleMode === 'FIT' || p.scaleMode === 'CROP')) {
        const targetW = resolvedBox?.w ?? node.width;
        const targetH = resolvedBox?.h ?? node.height;
        const normRot = p.scaleMode === 'CROP' ? 0 : (((p.rotation ?? 0) % 360) + 360) % 360;
        let rawTransform: Matrix | undefined;
        let invertError: string | undefined;
        if (!zeroNoiseFilters(p.filters)) {
          invertError = 'unsupported image filters';
          blockers.push({ code: 'export.unsupported', path: '/fills/' + i, detail: 'image paint parameters', layerName: node.name });
        } else if (normRot !== 0 && normRot !== 90 && normRot !== 180 && normRot !== 270) {
          invertError = 'unsupported image rotation ' + normRot;
          blockers.push({ code: 'export.unsupported', path: '/fills/' + i, detail: 'image rotation', layerName: node.name });
        } else if (p.scaleMode === 'CROP') {
          if (!p.imageTransform) invertError = 'missing imageTransform';
          else {
            try { rawTransform = inverse(p.imageTransform as Matrix); }
            catch { invertError = 'singular imageTransform'; }
          }
          if (invertError) {
            blockers.push({ code: 'export.crop', path: '/fills/' + i, detail: invertError, layerName: node.name });
          }
        }
        if (invertError) {
          cropCheck = { ok: false, error: invertError };
        } else {
          const mat = reprojectImageMatrix(
            {
              origW: node.width,
              origH: node.height,
              paintMode: p.scaleMode,
              ...(normRot !== 0 && { paintRotation: normRot }),
              ...(rawTransform && { rawTransform }),
              ...(resolvedBox && { box: resolvedBox }),
            },
            sourceSize,
            targetW,
            targetH,
          );
          const fields = mat ? cropFields(mat, targetW, targetH, sourceSize) : undefined;
          cropCheck = fields
            ? {
                ok: true,
                cropX: roundNum(fields.cropX),
                cropY: roundNum(fields.cropY),
                cropZoom: roundNum(fields.cropZoom),
                cropRotation: roundNum(fields.cropRotation),
                cropFlipY: fields.cropFlipY,
              }
            : { ok: false, error: 'cropFields rejected (skew, aspect ratio, or zoom out of range)' };
          if (!fields) {
            blockers.push({ code: 'export.crop', path: '/fills/' + i, detail: 'skew, aspect ratio or zoom', layerName: node.name });
          }
        }
      } else if (p.scaleMode === 'TILE') {
        cropCheck = { ok: false, error: 'TILE scaleMode unsupported' };
        blockers.push({ code: 'export.unsupported', path: '/fills/' + i, detail: 'TILE scaleMode', layerName: node.name });
      }
      imageDiagnostics.push({
        fillIndex: i,
        scaleMode: p.scaleMode,
        rotation: roundNum(p.rotation ?? 0),
        opacity: roundNum(p.opacity ?? 1),
        imageHashPrefix: p.imageHash ? p.imageHash.slice(0, 12) : null,
        imageTransform: p.imageTransform ? cleanMatrix(p.imageTransform) : null,
        filters: p.filters ?? null,
        sourceImageSize: sourceSize,
        cropCheck,
      });
    }
  }

  // Effects dry-run check
  if ('effects' in node && hasVisibleEffects(node)) {
    if (!supportsEffects(node)) {
      blockers.push({ code: 'export.container-effects', path: '/effects', layerName: node.name });
    } else {
      try {
        const probeShape: Shape = {
          id: node.id, name: node.name, kind: resolvedVector ? 'vector' : 'rect',
          visible: node.visible, locked: node.locked, opacity: 'opacity' in node ? node.opacity : 1,
          w: resolvedBox?.w ?? node.width, h: resolvedBox?.h ?? node.height,
          transform: [[1, 0, 0], [0, 1, 0]],
          ...(resolvedVector && { vector: resolvedVector }),
          ...(visibleFills?.length === 1 && visibleFills[0].type === 'SOLID' && { fill: { color: '#000000', opacity: visibleFills[0].opacity ?? 1 } }),
          ...(visibleFills?.length === 1 && visibleFills[0].type === 'IMAGE' && { image: { id: 'probe', mode: 'FILL' } }),
          ...(parsedStroke && { stroke: parsedStroke }),
        };
        const isIdentityAxes = (matrix: Matrix) =>
          Math.abs(matrix[0][0] - 1) < 1e-5 && Math.abs(matrix[1][1] - 1) < 1e-5 &&
          Math.abs(matrix[0][1]) < 1e-5 && Math.abs(matrix[1][0]) < 1e-5;
        let axesMatch = rootAbs ? isIdentityAxes(rootAbs as Matrix) : true;
        let cursor: BaseNode | null = node.parent;
        for (let steps = 0; axesMatch && cursor && steps < 1024; steps++) {
          if ('absoluteTransform' in cursor) {
            const curAbs = safe(() => (cursor as SceneNode).absoluteTransform, undefined);
            if (curAbs) axesMatch = isIdentityAxes(curAbs as Matrix);
          }
          if (cursor === rootFrame || cursor.type === 'PAGE' || cursor.type === 'DOCUMENT') break;
          cursor = cursor.parent;
        }
        readEffects(activeEffects(node.effects), probeShape, '/effects', axesMatch);
      } catch (error) {
        blockers.push(asDiagnostic(error));
      }
    }
  }

  const buildPayload = (limits: { vertices: number; segments: number; regions: number; pathChars: number; strokeChars: number }) => ({
    schema: 'kartochnaya-layer-diagnostic/v1',
    node: {
      id: node.id,
      type: node.type,
      name: node.name,
      width: roundNum(node.width),
      height: roundNum(node.height),
      visible: node.visible,
      locked: node.locked,
      opacity: 'opacity' in node ? roundNum(node.opacity) : null,
      blendMode: 'blendMode' in node ? node.blendMode : null,
    },
    transforms: {
      relativeTransform: cleanMatrix(relTransform),
      absoluteTransform: cleanMatrix(safe(() => node.absoluteTransform, null)),
      absoluteBoundingBox: cleanRect(safe(() => 'absoluteBoundingBox' in node ? node.absoluteBoundingBox : null, null)),
      absoluteRenderBounds: cleanRect(safe(() => 'absoluteRenderBounds' in node ? node.absoluteRenderBounds : null, null)),
    },
    corners: {
      cornerRadius: 'cornerRadius' in node ? roundNum(node.cornerRadius) : null,
      topLeftRadius: 'topLeftRadius' in node ? roundNum(node.topLeftRadius) : null,
      topRightRadius: 'topRightRadius' in node ? roundNum(node.topRightRadius) : null,
      bottomRightRadius: 'bottomRightRadius' in node ? roundNum(node.bottomRightRadius) : null,
      bottomLeftRadius: 'bottomLeftRadius' in node ? roundNum(node.bottomLeftRadius) : null,
      cornerSmoothing: 'cornerSmoothing' in node ? roundNum(node.cornerSmoothing) : null,
    },
    mask: {
      isMask: 'isMask' in node ? node.isMask : false,
      maskType: 'maskType' in node ? node.maskType : null,
      parentType: parent?.type ?? null,
      parentClipsContent: parent && 'clipsContent' in parent ? parent.clipsContent : null,
      siblingCount: parentChildren?.length ?? 0,
      indexInParent,
      previousSiblingIsMask: Boolean(previousSibling && 'isMask' in previousSibling && previousSibling.isMask),
    },
    vectorNetwork: node.type === 'VECTOR'
      ? sanitizeVectorNetwork(node.vectorNetwork, limits.vertices, limits.segments, limits.regions)
      : null,
    vectorPaths: 'vectorPaths' in node
      ? summarizeVectorPaths(safe(() => (node as { vectorPaths?: VectorPaths }).vectorPaths, undefined), 16, limits.pathChars)
      : null,
    fillGeometry: 'fillGeometry' in node
      ? summarizeVectorPaths(safe(() => (node as { fillGeometry?: VectorPaths }).fillGeometry, undefined), 16, limits.pathChars)
      : null,
    strokeGeometry: 'strokeGeometry' in node
      ? summarizeVectorPaths(safe(() => (node as { strokeGeometry?: VectorPaths }).strokeGeometry, undefined), 16, limits.strokeChars)
      : null,
    fills: 'fills' in node ? sanitizePaints(node.fills) : null,
    fillStyleId: 'fillStyleId' in node ? roundNum(node.fillStyleId) : null,
    images: imageDiagnostics,
    strokes: 'strokes' in node ? sanitizePaints(node.strokes) : null,
    strokeProperties: 'strokes' in node ? {
      strokeStyleId: 'strokeStyleId' in node ? roundNum(node.strokeStyleId) : null,
      strokeWeight: 'strokeWeight' in node ? roundNum(node.strokeWeight) : null,
      strokeAlign: 'strokeAlign' in node ? node.strokeAlign : null,
      strokeJoin: 'strokeJoin' in node ? roundNum(node.strokeJoin) : null,
      strokeCap: 'strokeCap' in node ? roundNum(node.strokeCap) : null,
      strokeMiterLimit: 'strokeMiterLimit' in node ? roundNum(node.strokeMiterLimit) : null,
      dashPattern: 'dashPattern' in node ? node.dashPattern : null,
    } : null,
    effects: 'effects' in node ? node.effects.slice(0, 16).map(e => ({
      type: e.type,
      visible: e.visible,
      ...('radius' in e ? { radius: roundNum(e.radius) } : {}),
      ...('spread' in e ? { spread: roundNum(e.spread) } : {}),
      ...('offset' in e ? { offset: { x: roundNum(e.offset.x), y: roundNum(e.offset.y) } } : {}),
      ...('blendMode' in e ? { blendMode: e.blendMode } : {}),
      ...('showShadowBehindNode' in e ? { showShadowBehindNode: e.showShadowBehindNode } : {}),
      ...('color' in e ? { colorAlpha: roundNum(e.color.a) } : {}),
    })) : null,
    geometryClassification,
    nativeExportCheck: {
      compatible: blockers.length === 0,
      blockers,
    },
  });

  const tiers = [
    { vertices: 64, segments: 64, regions: 16, pathChars: 1024, strokeChars: 512 },
    { vertices: 24, segments: 24, regions: 8, pathChars: 512, strokeChars: 256 },
    { vertices: 8, segments: 8, regions: 4, pathChars: 256, strokeChars: 128 },
    { vertices: 4, segments: 4, regions: 2, pathChars: 128, strokeChars: 64 },
  ];
  for (const tier of tiers) {
    const json = JSON.stringify(buildPayload(tier), null, 2);
    if (json.length <= MAX_REPORT_CHARS) return json;
  }
  const compact = JSON.stringify(buildPayload({ vertices: 0, segments: 0, regions: 0, pathChars: 64, strokeChars: 0 }));
  if (compact.length <= MAX_REPORT_CHARS) return compact;
  return JSON.stringify({
    schema: 'kartochnaya-layer-diagnostic/v1',
    truncated: true,
    node: { id: node.id, type: node.type, name: node.name.slice(0, 200), width: roundNum(node.width), height: roundNum(node.height) },
    geometryClassification,
    nativeExportCheck: { compatible: blockers.length === 0, blockers: blockers.slice(0, 16) },
  });
}
