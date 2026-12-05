import { GateError } from './model.ts';

export const CLIP_TEXT_BOX = 'kartofx-text-clip-v1';

export function measureTextBox(node: TextNode, width: number, height: number, vertical: TextNode['textAlignVertical']) {
  node.resize(width, height);
  node.x = 0;
  node.y = 0;
  node.textAlignVertical = 'TOP';
  node.textAutoResize = 'HEIGHT';
  const naturalHeight = node.height;
  if (!Number.isFinite(naturalHeight) || naturalHeight <= 0) throw new GateError('projection.text-height');
  const bounds = node.absoluteRenderBounds;
  const [x, y] = node.absoluteTransform.map(row => row[2]);
  const extendsPastBox = bounds && (bounds.x < x - 0.02 || bounds.y < y - 0.02 ||
    bounds.x + bounds.width > x + width + 0.02 || bounds.y + bounds.height > y + height + 0.02);
  node.textAutoResize = 'NONE';
  node.resize(width, Math.max(height, naturalHeight));
  node.textAlignVertical = vertical;
  return Boolean(extendsPastBox || naturalHeight > height + 0.02);
}

export function clipChild(frame: FrameNode, path: string): TextNode {
  const [child] = frame.children;
  const identity = [[1, 0, 0], [0, 1, 0]];
  if (frame.children.length !== 1 || child.type !== 'TEXT' || !frame.clipsContent || frame.isMask ||
    frame.layoutMode !== 'NONE' || frame.cornerRadius !== 0 || typeof frame.fills === 'symbol' || frame.fills.length || frame.strokes.length ||
    !child.visible || child.locked || child.opacity !== 1 ||
    Math.abs(child.width - frame.width) > 0.02 || child.height + 0.02 < frame.height ||
    !child.relativeTransform.every((row, i) => row.every((part, j) => Math.abs(part - identity[i][j]) < 0.001))) {
    throw new GateError('export.text-clip-structure', path);
  }
  return child;
}
