import { packetRecovery } from '../../../src/exchange/recovery.mjs';
import { writeMarkedLine } from './marked-line.ts';
import { nativeRecoveryWriter } from './recovery.ts';
import { writeEffect } from './effects.ts';
import { strokeDashPattern } from '../../../src/core/stroke-pattern.mjs';
import type { ShapeNode } from './stroke.ts';
import { asDiagnostic, fontKey, GateError, inverse, multiply, SERIES_FRAME, TEMPLATE_FRAME, type Diagnostic, type Matrix, type Node, type Shape, type Solid, type Text, type TextStyle } from './model.ts';
import { observeNamedFace } from './fonts.ts';
import { CLIP_TEXT_BOX, measureTextBox } from './text-box.ts';
import { assignListText, writeLists } from './lists.ts';
import { gradientInBox, writeGradient } from './gradient.ts';
import { readEditableVector, writeEditableVector } from './vector.ts';
import { readQuadraticRectangle, writeQuadraticRectangle } from './quadratic-rectangle.ts';
import type { Plan } from './preflight.ts';
import type { Fault, Metric } from './protocol.ts';

declare const __F2_DEV__: boolean;

export function paint({ color, opacity }: Solid): SolidPaint {
  const part = (at: number) => parseInt(color.slice(at, at + 2), 16) / 255;
  return { type: 'SOLID', opacity, color: { r: part(1), g: part(3), b: part(5) } };
}

function height(style: TextStyle): LineHeight {
  const { lineHeight } = style;
  if (lineHeight === 'auto') return { unit: 'AUTO' };
  if (typeof lineHeight === 'number') return { unit: 'PERCENT', value: lineHeight * 100 };
  return { unit: lineHeight.unit === 'px' ? 'PIXELS' : 'PERCENT', value: lineHeight.value };
}

function writeText(api: PluginAPI, node: TextNode, text: Text, fonts: Plan['fonts']['resolved'], hasGradient: boolean) {
  const { base } = text;
  const baseFace = fonts.get(fontKey(base.font))!;
  node.fontName = baseFace;
  node.textAutoResize = 'NONE';
  node.fontSize = base.size;
  assignListText(api, node, text);
  observeNamedFace(api, baseFace, node.fontName);
  node.textAlignHorizontal = text.align;
  node.fills = base.fill ? [paint(base.fill)] : [];
  node.lineHeight = height(base);
  node.letterSpacing = { unit: 'PIXELS', value: base.letterSpacing };
  node.textDecoration = base.decoration;
  if (base.decoration === 'UNDERLINE') {
    node.textDecorationSkipInk = false;
    if (base.underline?.pattern) node.textDecorationStyle = base.underline.pattern;
    if (base.underline?.color) node.textDecorationColor = { value: paint(base.underline.color) };
    if (base.underline?.thickness !== undefined) node.textDecorationThickness = { unit: 'PIXELS', value: base.underline.thickness };
    if (base.underline?.offset !== undefined) node.textDecorationOffset = { unit: 'PIXELS', value: base.underline.offset };
  }
  node.textCase = base.textCase ?? 'ORIGINAL';
  for (const run of text.runs) {
    const { start, end } = run;
    const face = fonts.get(fontKey(run.font))!;
    node.setRangeFontName(start, end, face);
    observeNamedFace(api, face, node.getRangeFontName(start, end));
    node.setRangeFontSize(start, end, run.size);
    if (!hasGradient) node.setRangeFills(start, end, run.fill ? [paint(run.fill)] : []);
    node.setRangeLineHeight(start, end, height(run));
    node.setRangeLetterSpacing(start, end, { unit: 'PIXELS', value: run.letterSpacing });
    node.setRangeTextDecoration(start, end, run.decoration);
    if (run.decoration === 'UNDERLINE') {
      node.setRangeTextDecorationSkipInk(start, end, false);
      if (run.underline || base.underline) {
        node.setRangeTextDecorationStyle(start, end, run.underline?.pattern ?? 'SOLID');
        node.setRangeTextDecorationColor(start, end, { value: run.underline?.color ? paint(run.underline.color) : 'AUTO' });
        node.setRangeTextDecorationThickness(start, end, run.underline?.thickness === undefined
          ? { unit: 'AUTO' } : { unit: 'PIXELS', value: run.underline.thickness });
        node.setRangeTextDecorationOffset(start, end, run.underline?.offset === undefined
          ? { unit: 'AUTO' } : { unit: 'PIXELS', value: run.underline.offset });
      }
    }
    node.setRangeTextCase(start, end, run.textCase ?? 'ORIGINAL');
  }
  writeLists(api, node, text);
  if (node.characters !== text.value) throw new GateError('projection.text-value');
}

function writeShape(node: ShapeNode, item: Shape, imageHashes: Plan['images'], path: string) {
  if (node.type !== 'VECTOR') node.resize(item.w, item.h);
  else if (item.vector) writeEditableVector(node, { ...item, vector: item.vector });
  else writeQuadraticRectangle(node, { ...item, corner: item.corner!, quadraticCorners: item.quadraticCorners! });
  if (node.type === 'RECTANGLE' && item.corner !== undefined) node.cornerRadius = item.corner;
  if (node.type !== 'LINE') node.fills = item.gradient ? [writeGradient(item.gradient, item.w, item.h)] : item.fill ? [paint(item.fill)] : [];
  node.strokes = [];
  if (item.stroke) {
    node.strokes = [paint(item.stroke)];
    node.strokeAlign = 'CENTER';
    node.strokeJoin = item.stroke.join ?? 'MITER';
    node.strokeCap = item.stroke.cap ?? 'NONE';
    node.dashPattern = strokeDashPattern(item.stroke.dash?.toLowerCase(), item.stroke.width, item.stroke.dashProfile?.toLowerCase());
    node.strokeWeight = item.stroke.width;
  }
  if (item.effects || item.effect) node.effects = (item.effects ?? [item.effect!]).map(writeEffect);
  if (item.image) node.fills = [{
    type: 'IMAGE', scaleMode: item.image.mode, imageHash: imageHashes.get(item.image.id)!,
    ...(item.image.transform && { imageTransform: inverse(item.image.transform) }),
    ...(item.image.opacity !== undefined && { opacity: item.image.opacity }),
  }];
  if (node.type === 'VECTOR' && item.vector) readEditableVector(node, Boolean(item.fill || item.gradient || item.image), path);
  if (node.type === 'VECTOR' && item.quadraticCorners) {
    const observed = readQuadraticRectangle(node, Boolean(item.fill || item.gradient));
    const expected = item.quadraticCorners!;
    if (!observed || [item.w, item.h].some((size, axis) =>
      Math.abs(observed.corner * observed.quadraticCorners[axis] - item.corner! * expected[axis]) *
        size / Math.min(item.w, item.h) > .001)) throw new GateError('projection.vector-corners', path, undefined, item.name);
  }
}

function projectionMatches(expected: Matrix, actual: Matrix, w: number, h: number) {
  const points = [[0, 0], [w, 0], [0, h], [w, h]];
  return expected.every(([a, b, t], axis) => {
    const [c, d, u] = actual[axis];
    return points.every(([x, y]) => Math.abs((a - c) * x + (b - d) * y + t - u) <= 0.12);
  });
}

function sameChildren(container: FrameNode | GroupNode, expected: SceneNode[]) {
  const actual = container.children;
  return actual.length === expected.length && expected.every((node, index) => actual[index].id === node.id);
}

export type ImportPlacement = {
  parent: PageNode | SectionNode;
  x: number;
  y: number;
  name?: string;
  afterCreate?: (frame: FrameNode, index: number) => void;
};

export type ApplyImportOptions = {
  placements?: ImportPlacement[];
  skipCommitUndo?: boolean;
};

export function applyImport(api: PluginAPI, plan: Plan, fault: Fault,
  isCurrent: () => boolean, metrics: Metric[], options?: ApplyImportOptions) {
  const created: SceneNode[] = [];
  const diagnostics: Diagnostic[] = [];
  const time = Date.now();
  let path = '';
  const injected = (point: Fault) => {
    if ((typeof __F2_DEV__ === 'undefined' || __F2_DEV__) && point === fault) throw new GateError('dev.fault', path, point);
  };
  const remember = <T extends SceneNode>(node: T): T => {
    created.push(node);
    if (created.length === 1) injected('first');
    return node;
  };
  const requireCurrent = () => { if (!isCurrent()) throw new GateError('operation.context'); };
  try {
    requireCurrent();
    const center = api.viewport.center;
    const slides = plan.documents.flatMap(({ kind, name, slides }) => {
      const series = kind === 'card' && slides.length > 1
        ? JSON.stringify({ key: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2), name }) : '';
      return slides.map(slide => ({ kind, slide, series }));
    });
    const rowHeight = Math.max(...slides.map(({ slide }) => slide.height));
    let x = center.x;
    for (const child of api.currentPage.children) {
      const bounds = ('absoluteRenderBounds' in child ? child.absoluteRenderBounds : null) ?? child.absoluteBoundingBox;
      if (bounds && bounds.y <= center.y + rowHeight + 80 && bounds.y + bounds.height >= center.y - 80) {
        x = Math.max(x, bounds.x + bounds.width + 80);
      }
    }
    const storeRecovery = nativeRecoveryWriter(api);
    for (const [index, { kind, slide, series }] of slides.entries()) {
      requireCurrent();
      path = '/canvases/' + index;
      const placement = options?.placements?.[index];
      const frame = remember(api.createFrame());
      frame.resize(slide.width, slide.height);
      frame.name = placement?.name ?? slide.name;
      if (kind === 'template') frame.setPluginData(TEMPLATE_FRAME, '1');
      if (series) frame.setPluginData(SERIES_FRAME, series);
      frame.fills = slide.background ? [paint(slide.background)] : [];
      frame.clipsContent = true;
      if (placement) {
        if (placement.parent !== api.currentPage) placement.parent.appendChild(frame);
        frame.x = placement.x;
        frame.y = placement.y;
      } else {
        frame.x = x;
        frame.y = center.y;
        x += slide.width + 80;
      }
      const expected: { path: string; spec: Exclude<Node, { kind: 'group' }>; node: SceneNode; recoveryNode?: SceneNode }[] = [];
      const create = (item: Node, at: string): SceneNode => {
        path = at;
        let node: SceneNode;
        if (item.kind === 'group') {
          const children = item.children.map((child, i) => create(child, at + '/children/' + i));
          path = at;
          const group = remember(api.group(children, frame));
          injected('group');
          if (!sameChildren(group, children)) throw new GateError('projection.order', at);
          node = group;
        } else if (item.kind === 'line' && item.markers && item.stroke) {
          const { group, shaft } = writeMarkedLine(api, frame, item, item.markers, item.stroke, remember, paint(item.stroke));
          node = group;
          injected('append');
          injected('group');
          expected.push({ path: at, spec: item, node: shaft, recoveryNode: group });
        } else {
          const leaf = remember(item.kind === 'text' ? api.createText() :
            item.kind === 'ellipse' ? api.createEllipse() : item.kind === 'line' ? api.createLine() : item.kind === 'vector' || item.quadraticCorners ? api.createVector() : api.createRectangle());
          frame.appendChild(leaf);
          injected('append');
          node = leaf;
          if (item.kind === 'text' && leaf.type === 'TEXT') {
            writeText(api, leaf, item.text, plan.fonts.resolved, Boolean(item.gradient));
            const measure = Boolean(item.text.value) && (plan.measureFixedText || item.text.clip);
            const overflow = measure && measureTextBox(leaf, item.w, item.h, item.text.vertical);
            if (item.text.clip || overflow) {
              const clip = remember(api.createFrame());
              frame.insertChild(frame.children.indexOf(leaf), clip);
              clip.resize(item.w, item.h);
              clip.fills = [];
              clip.clipsContent = true;
              clip.setPluginData(CLIP_TEXT_BOX, '1');
              clip.appendChild(leaf);
              leaf.relativeTransform = [[1, 0, 0], [0, 1, 0]];
              leaf.name = item.name;
              if (!measure) {
                leaf.resize(item.w, item.h);
                leaf.textAlignVertical = item.text.vertical;
              }
              node = clip;
            } else {
              leaf.resize(item.w, item.h);
              leaf.textAlignVertical = item.text.vertical;
            }
            if (item.gradient) {
              const gradient = gradientInBox(item.gradient, item.w, item.h, leaf.width, leaf.height);
              leaf.fills = [writeGradient(gradient, leaf.width, leaf.height)];
            }
          } else writeShape(leaf as ShapeNode, item as Shape, plan.images, at);
          node.relativeTransform = item.transform;
          node.opacity = item.opacity;
          expected.push({ path: at, spec: item, node });
        }
        node.name = item.name;
        node.visible = item.visible;
        node.locked = item.locked;
        return node;
      };
      const top = slide.nodes.map((item, i) => create(item, '/canvases/' + index + '/nodes/' + i));
      if (!sameChildren(frame, top)) throw new GateError('projection.order', '/canvases/' + index);
      const toCanvas = inverse(frame.absoluteTransform);
      for (const { path, spec, node, recoveryNode } of expected) {
        if (Math.abs(node.width - spec.w) > 0.02 || Math.abs(node.height - spec.h) > 0.02 ||
            !projectionMatches(spec.transform, multiply(toCanvas, node.absoluteTransform), spec.w, spec.h)) {
          throw new GateError('projection.host-transform', path, undefined, spec.name);
        }
        const recovery = packetRecovery(spec);
        if (spec.kind === 'text') {
          const leading = [spec.text.base, ...spec.text.runs].map(style => style.lineHeight);
          if (leading.some(value => typeof value === 'number') && !leading.some(value => typeof value === 'object'))
            recovery.legacyLineHeight = true;
        }
        if (Object.keys(recovery).length) storeRecovery(recoveryNode ?? node, recovery);
      }
      placement?.afterCreate?.(frame, index);
    }
    requireCurrent();
    injected('commit');
    if (!options?.skipCommitUndo) api.commitUndo();
    metrics.push({ name: 'apply-ms', value: Date.now() - time });
    return { count: slides.length, diagnostics };
  } catch (error) {
    metrics.push({ name: 'apply-ms', value: Date.now() - time });
    const rollback = Date.now();
    const owned = created.reverse();
    // Some nodes may already be gone after removing their frame or group.
    // Retry once for any survivors before reporting individual IDs.
    for (let attempt = 0; attempt < 2; attempt++) {
      for (const node of owned) {
        try { if (!node.removed) node.remove(); } catch { /* Reconcile survivors below. */ }
      }
    }
    const remaining = owned.filter(node => !node.removed);
    for (const node of remaining.slice(0, 220)) diagnostics.push({ code: 'rollback.remaining', path: node.id });
    if (remaining.length > 220) diagnostics.push({ code: 'rollback.count', path: '', detail: String(remaining.length) });
    metrics.push({ name: 'rollback-ms', value: Date.now() - rollback });
    const reason = asDiagnostic(error, 'projection.host-error');
    diagnostics.unshift({ ...reason, path: reason.path || path });
    if (created.length && !remaining.length) diagnostics.push({ code: 'rollback.complete', path: '' });
    return { count: 0, diagnostics, failed: true };
  }
}
