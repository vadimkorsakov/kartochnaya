import { decodeBytes } from '../exchange.ts';

// Synthetic scene for physical acceptance of operations outside the exchange subset.
export async function makeGraphicsProbe(api: PluginAPI, png: string) {
  const img = api.createImage(decodeBytes(png));
  const frame = api.createFrame();
  const created: SceneNode[] = [frame];
  const add = <T extends SceneNode>(node: T): T => { created.push(node); frame.appendChild(node); return node; };
  try {
    frame.name = 'F0 · маска, кадрирование и градиент';
    frame.resize(560, 320);
    frame.x = api.viewport.center.x;
    frame.y = api.viewport.center.y;
    frame.clipsContent = true;
    const gradient = add(api.createRectangle());
    gradient.name = 'Радиальный градиент';
    gradient.resize(260, 190);
    gradient.x = 35;
    gradient.y = 42;
    gradient.cornerRadius = 28;
    gradient.fills = [{
      type: 'GRADIENT_RADIAL',
      gradientTransform: [[1.15, 0, -.05], [0, 1, 0]],
      gradientStops: [
        { position: 0, color: { r: 0.8, g: 0.95, b: 1, a: 1 } },
        { position: 1, color: { r: 0.15, g: 0.22, b: 0.7, a: 0.8 } },
      ],
    }];
    gradient.strokes = [{ type: 'SOLID', color: { r: .1, g: .1, b: .2 } }];
    gradient.strokeWeight = 3;
    gradient.dashPattern = [9, 5];
    gradient.effects = [{
      type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: .25 },
      offset: { x: 5, y: 8 }, radius: 11, spread: 0, visible: true, blendMode: 'NORMAL',
    }];
    const mask = add(api.createEllipse());
    mask.name = 'Альфа-маска';
    mask.resize(145, 130);
    mask.x = 330;
    mask.y = 40;
    mask.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];
    mask.isMask = true;
    mask.maskType = 'ALPHA';
    const image = add(api.createRectangle());
    image.name = 'Изображение с кадрированием';
    image.resize(175, 145);
    image.x = 310;
    image.y = 30;
    image.fills = [{
      type: 'IMAGE', scaleMode: 'CROP', imageHash: img.hash,
      imageTransform: [[.65, 0, .15], [0, .65, .15]],
    }];
    const masked = api.group([mask, image], frame);
    created.push(masked);
    masked.name = 'Изолированный диапазон маски';
    masked.rotation = 18;
    const outline = add(api.createVector());
    outline.name = 'Редактируемый контур';
    outline.vectorPaths = [{ windingRule: 'NONZERO', data: 'M 0 42 C 20 0 80 0 100 42 L 50 70 Z' }];
    outline.x = 350;
    outline.y = 205;
    outline.fills = [{ type: 'SOLID', color: { r: .62, g: .38, b: .85 } }];
    return frame;
  } catch (error) {
    for (const node of created.reverse()) if (!node.removed) node.remove();
    throw error;
  }
}
