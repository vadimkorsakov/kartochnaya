import { EXCHANGE_LIMITS } from '../../../src/exchange/index.mjs';
import { GateError } from './model.ts';

/** Use layer tree order, including for selected frames nested in sections. */
export function orderedFrames(page: PageNode, selection: readonly SceneNode[]) {
  if (selection.length > EXCHANGE_LIMITS.slides || selection.some(node => node.type !== 'FRAME')) return [];
  const childPositions = new Map<BaseNode, Map<string, number>>();
  const entries = (selection as readonly FrameNode[]).map(frame => {
    const order: number[] = [];
    let node: BaseNode = frame;
    while (node !== page) {
      const parent: BaseNode['parent'] = node.parent;
      if (!parent || !('children' in parent) || order.length >= 64) return;
      let index = childPositions.get(parent);
      if (!index) {
        index = new Map(parent.children.map((child, i) => [child.id, i]));
        childPositions.set(parent, index);
      }
      const position = index.get(node.id);
      if (position === undefined) return;
      order.push(position);
      node = parent;
    }
    return { frame, order: order.reverse() };
  });
  if (entries.some(item => item === undefined)) return [];
  return entries.filter(item => item !== undefined).sort((a, b) => {
    for (let i = 0; i < Math.min(a.order.length, b.order.length); i++) {
      if (a.order[i] !== b.order[i]) return a.order[i] - b.order[i];
    }
    return a.order.length - b.order.length;
  }).map(({ frame }) => frame);
}

export function previewFrames(page: PageNode) {
  return orderedFrames(page, page.selection).map(frame => ({
    id: frame.id, name: frame.name.slice(0, 200),
    width: Math.min(1_000_000, Math.round(frame.width)), height: Math.min(1_000_000, Math.round(frame.height)),
  }));
}

export function chooseFrames(page: PageNode, selection: readonly SceneNode[], ids?: readonly string[]) {
  const frames = orderedFrames(page, selection);
  if (!ids) return frames;
  const byId = new Map(frames.map(frame => [frame.id, frame]));
  if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) {
    throw new GateError('operation.context');
  }
  return ids.map(id => byId.get(id)!);
}
