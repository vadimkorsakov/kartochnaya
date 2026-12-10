export const photos = [
  'baseline.jpg', 'progressive-icc-exif.jpg', 'baseline-restart.jpg', 'progressive-restart.jpg',
  'sequential-multiscan.jpg', 'orientation-6.jpg', 'indexed.png', 'rgba-icc.png', 'alpha.webp', 'opaque.webp', 'static.gif',
];

const rgb = (r, g, b) => ({ r, g, b });
const solid = color => ({ type: 'SOLID', color });
const navy = rgb(.06, .09, .16), white = rgb(.96, .97, .98), lime = rgb(.81, .98, .42);

export async function makePhotoLayouts(api, loadPhoto, unavailable = (name, error) => { throw error; }) {
  const fonts = ['Regular', 'Bold'].map(style => ({ family: 'Inter', style }));
  await Promise.all(fonts.map(face => api.loadFontAsync(face)));
  const images = new Map();
  for (const name of photos) {
    try {
      const image = api.createImage(await loadPhoto(name));
      images.set(name, { hash: image.hash, ...await image.getSizeAsync() });
    } catch (error) {
      unavailable(name, error);
    }
  }
  function place(parent, node, name, x, y, w, h) {
    parent.appendChild(node);
    node.name = name;
    node.resize(w, h);
    node.x = x;
    node.y = y;
    return node;
  }
  function text(parent, name, content, x, y, w, h, fontSize, bold, color) {
    const node = api.createText();
    node.fontName = fonts[Number(bold)];
    node.fontSize = fontSize;
    node.characters = content;
    node.fills = [solid(color)];
    node.textAutoResize = 'NONE';
    return place(parent, node, name, x, y, w, h);
  }
  return [
    { title: 'Орбита', subtitle: 'Фотовыставка о людях и полётах', names: [...photos.slice(0, 6), photos[0]] },
    { title: 'Старт', subtitle: 'Космос в архивных фотографиях', names: photos.slice(6) },
  ].map(({ title, subtitle, names }, index) => {
    const frame = place(api.currentPage, api.createFrame(), 'QA-15 · ' + title, index * 2140, 0, 2000, 2000);
    frame.fills = [solid(navy)];
    text(frame, 'Серия', 'АРХИВ NASA  /  ВЫСТАВКА', 72, 50, 1856, 55, 38, true, lime);
    text(frame, 'Заголовок', title.toUpperCase(), 72, 112, 1856, 174, 143, true, white);
    text(frame, 'Подзаголовок', subtitle, 72, 298, 1856, 78, 53, false, white);
    const gallery = place(frame, api.createFrame(), 'Фотогалерея', 72, 420, 1856, 1450);
    gallery.clipsContent = false;
    gallery.fills = [{
      type: 'GRADIENT_LINEAR', gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [
        { position: 0, color: { ...rgb(.12, .17, .27), a: 1 } },
        { position: 1, color: { ...navy, a: 1 } },
      ],
    }];
    const date = text(gallery, 'Дата', '12 — 24 декабря', 1130, 232, 600, 58, 48, false, white);
    const tag = text(gallery, 'Подпись', 'Из коллекции\nNASA', 1130, 52, 600, 166, 68, true, lime);
    const rule = place(gallery, api.createRectangle(), 'Линия', 1130, 315, 545, 8);
    rule.fills = [solid(lime)];
    api.group([date, tag, rule], gallery).name = 'Подпись и дата';

    names.forEach((name, i) => {
      const image = images.get(name);
      const crop = i === names.length - 1 && images.has(name);
      const x = i ? ((i - 1) % 3) * 620 + 36 : 36;
      const y = i ? 862 + Math.floor((i - 1) / 3) * 282 : 36;
      const w = i ? (crop ? image.width : 575) : 1024;
      const h = i ? (crop ? image.height : 234) : 760;
      const scale = crop ? 245 / Math.max(w, h) : 1;
      const rect = place(gallery, api.createRectangle(), name, x, y, w * scale, h * scale);
      rect.cornerRadius = 18;
      rect.fills = image ? [{
        type: 'IMAGE', imageHash: image.hash, scaleMode: crop ? 'CROP' : i ? 'FIT' : 'FILL',
        ...(crop && { imageTransform: [[.75, 0, .125], [0, .75, .125]] }),
      }] : [solid(rgb(.7, .14, .2))];
      if (crop) rect.relativeTransform = [[0, -1, x + h * scale], [1, 0, y]];
    });
    return frame;
  });
}
