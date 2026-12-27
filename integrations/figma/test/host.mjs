import { parseVectorPath, vectorBounds } from '../../../src/exchange/vector-path.mjs';

const identity = () => [[1, 0, 0], [0, 1, 0]];
const multiply = (a, b) => a.map(([x, y, z]) => [
  x * b[0][0] + y * b[1][0], x * b[0][1] + y * b[1][1], x * b[0][2] + y * b[1][2] + z,
]);

export function mockHost({ imageBytes, fontNames, imageDimensions, namedVariations = {}, send = () => {} } = {}) {
  const handlers = new Map(), nodes = [], images = new Map();
  const stats = { creates: 0, imageCalls: 0, loads: [], commits: 0, removes: [], fontsLists: 0, pageLoads: 0 };
  const faults = {};
  let sequence = 0;
  let page;
  const mixed = Symbol('mixed');
  const nativeOffset = (value, offset) => faults.scalarList
    ? [...value].slice(0, offset).join('').length
    : offset;
  const listBounds = (value, start, end) => {
    const a = nativeOffset(value, start), b = nativeOffset(value, end);
    if (!faults.scalarList || a === 0 && b === value.length) return [a, b];
    const lf = value.indexOf('\n', b - 1);
    const first = a > 0 ? value.lastIndexOf('\n', a - 1) + 1 : 0;
    const last = lf < 0 ? value.length : lf === first ? lf + 1 : lf;
    return [first, last];
  };
  const resolveFace = font => {
    const variationSettings = namedVariations[JSON.stringify([font.family, font.style])];
    return variationSettings ? { ...font, variationSettings: { ...variationSettings, ...font.variationSettings } } : font;
  };
  function make(type, parent, index = parent?._children?.length ?? parent?.children?.length) {
    const pluginData = new Map();
    const backingChildren = [];
    let pageLoaded = true;
    const node = {
      type, id: 'n:' + ++sequence, name: type, visible: true, locked: false, removed: false,
      parent, _children: backingChildren, width: 100, height: 100, relativeTransform: identity(),
      opacity: 1, fills: [], strokes: [], strokeAlign: 'CENTER', strokeWeight: 1, strokeJoin: 'MITER', strokeCap: 'NONE', dashPattern: [],
      cornerRadius: 0, cornerSmoothing: 0, layoutMode: 'NONE', effects: [], blendMode: 'NORMAL',
      arcData: { startingAngle: 0, endingAngle: 2 * Math.PI, innerRadius: 0 }, clipsContent: true,
      characters: '', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 12, letterSpacing: { unit: 'PIXELS', value: 0 },
      lineHeight: { unit: 'AUTO' }, textDecoration: 'NONE', textCase: 'ORIGINAL', textTruncation: 'DISABLED',
      textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', paragraphSpacing: 0, paragraphIndent: 0, runs: [], listRanges: [],
      get x() { return this.relativeTransform[0][2]; }, set x(value) { this.relativeTransform[0][2] = value; },
      get y() { return this.relativeTransform[1][2]; }, set y(value) { this.relativeTransform[1][2] = value; },
      get absoluteTransform() {
        const result = this.parent
          ? multiply(this.parent.absoluteTransform, this.relativeTransform)
          : this.relativeTransform.map(row => [...row]);
        if (faults.transform && this.type === 'RECTANGLE') result[0][2] += 1;
        return result;
      },
      get absoluteRenderBounds() {
        const transform = this.absoluteTransform;
        return { x: transform[0][2], y: transform[1][2], width: this.width + (faults.textInkWidth?.(this) ?? 0),
          height: this.height };
      },
      get absoluteBoundingBox() {
        const t = this.absoluteTransform;
        const corners = [[0, 0], [this.width, 0], [0, this.height], [this.width, this.height]];
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [cx, cy] of corners) {
          const px = t[0][0] * cx + t[0][1] * cy + t[0][2];
          const py = t[1][0] * cx + t[1][1] * cy + t[1][2];
          if (px < minX) minX = px;
          if (py < minY) minY = py;
          if (px > maxX) maxX = px;
          if (py > maxY) maxY = py;
        }
        return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
      },
      getPluginData(key) { return pluginData.get(key) ?? ''; },
      setPluginData(key, value) { pluginData.set(key, value); },
      resize(w, h) { this.width = w; this.height = h; },
      resizeWithoutConstraints(w, h) { this.width = w; this.height = h; },
      appendChild(child) { this.insertChild(this._children.length, child); },
      insertChild(i, child) {
        if (child.parent) child.parent._children.splice(child.parent._children.indexOf(child), 1);
        child.parent = this;
        this._children.splice(i, 0, child);
      },
      remove() {
        if (faults.remove?.(this)) throw new Error('removal refused');
        stats.removes.push(this.id);
        const discard = item => {
          item.removed = true;
          item._children.forEach(discard);
        };
        discard(this);
        if (this.parent) this.parent._children.splice(this.parent._children.indexOf(this), 1);
      },
      exportAsync: async () => imageBytes,
      getRangeFontName(start, end) {
        return this.runs.find(range => range.start <= start && end <= range.end)?.fontName ?? this.fontName;
      },
      getRangeListOptions(start, end) {
        const a = nativeOffset(this.characters, start), b = nativeOffset(this.characters, end);
        const relevant = this.listRanges.filter(range => range.start < b && range.end > a);
        let cursor = a;
        const values = new Set();
        for (const range of relevant.sort((left, right) => left.start - right.start)) {
          if (range.start > cursor) values.add('NONE');
          values.add(range.listOptions.type);
          cursor = Math.max(cursor, range.end);
        }
        if (cursor < b) values.add('NONE');
        return values.size > 1 ? mixed : { type: [...values][0] ?? 'NONE' };
      },
      setRangeListOptions(start, end, listOptions) {
        if (start >= end || end > this.characters.length) throw new Error('invalid list range');
        if (faults.textList) throw new Error('list setter refused');
        [start, end] = listBounds(this.characters, start, end);
        if (start === 0 && end === this.characters.length && listOptions.type === 'NONE') {
          this.listRanges = [];
          return;
        }
        const range = this.listRanges.find(range => range.start === start && range.end === end);
        if (faults.listBleed && listOptions.type !== 'NONE' && this.characters[end] === '\n' && end + 1 < this.characters.length) {
          const nextStart = end + 1;
          const lf = this.characters.indexOf('\n', nextStart);
          const nextEnd = lf === -1 ? this.characters.length : lf === nextStart ? lf + 1 : lf;
          this.setRangeListOptions(nextStart, nextEnd, { type: 'NONE' });
          this.listRanges.find(range => range.start === nextStart && range.end === nextEnd).listOptions = listOptions;
        }
        if (faults.listCannotClear && listOptions.type === 'NONE' && range && range.listOptions.type !== 'NONE') return;
        if (range) range.listOptions = listOptions;
        else this.listRanges.push({ start, end, listOptions, listSpacing: 0 });
      },
      setRangeListSpacing(start, end, value) {
        const [a, b] = listBounds(this.characters, start, end);
        this.listRanges.find(range => range.start === a && range.end === b).listSpacing = value;
      },
      getRangeListSpacing(start, end) {
        const a = nativeOffset(this.characters, start), b = nativeOffset(this.characters, end);
        return this.listRanges.find(range => range.start <= a && b <= range.end)?.listSpacing ?? 0;
      },
      getRangeIndentation(start, end) {
        const a = nativeOffset(this.characters, start), b = nativeOffset(this.characters, end);
        const listOptions = this.getRangeListOptions(start, end);
        if (typeof listOptions === 'symbol') return mixed;
        const range = this.listRanges.find(range => range.start <= a && b <= range.end);
        return range?.indentation ?? (listOptions.type === 'NONE' ? 0 : 1);
      },
      getStyledTextSegments(fields) {
        const styles = ['fontName', 'fontSize', 'fills', 'lineHeight', 'letterSpacing', 'textDecoration', 'textCase',
          'textDecorationSkipInk', 'textDecorationStyle', 'textDecorationColor', 'textDecorationThickness', 'textDecorationOffset'];
        const base = Object.fromEntries(styles.map(name => [name, this[name]]));
        const fontRanges = fields?.length === 1 && fields[0] === 'listOptions' ? [] : this.runs;
        const listRanges = !fields || fields.includes('listOptions') || fields.includes('listSpacing') ? this.listRanges : [];
        const points = [...new Set([0, this.characters.length,
          ...[...fontRanges, ...listRanges].flatMap(run => [run.start, run.end])])].sort((a, b) => a - b);
        return points.slice(0, -1).map((start, index) => {
          const end = points[index + 1];
          const run = this.runs.find(run => run.start <= start && end <= run.end);
          const list = this.listRanges.find(range => range.start <= start && end <= range.end);
          const listOptions = list?.listOptions ?? { type: 'NONE' };
          const indentation = list?.indentation ?? (listOptions.type === 'NONE' ? 0 : 1);
          const segment = { ...base, ...run, listOptions, indentation, start, end };
          if (segment.textDecoration === 'STRIKETHROUGH') {
            segment.textDecorationStyle = 'SOLID';
            segment.textDecorationColor = { value: 'AUTO' };
          }
          return segment;
        });
      },
    };
    for (const [part, name] of [
      ['FontName', 'fontName'], ['FontSize', 'fontSize'], ['Fills', 'fills'], ['LineHeight', 'lineHeight'],
      ['LetterSpacing', 'letterSpacing'], ['TextDecoration', 'textDecoration'], ['TextCase', 'textCase'],
      ['TextDecorationSkipInk', 'textDecorationSkipInk'],
      ['TextDecorationStyle', 'textDecorationStyle'], ['TextDecorationColor', 'textDecorationColor'],
      ['TextDecorationThickness', 'textDecorationThickness'], ['TextDecorationOffset', 'textDecorationOffset'],
    ]) {
      node['setRange' + part] = function (start, end, value) {
        if (faults.textRange) throw new Error('range setter refused');
        if (start < 0 || start >= end || end > this.characters.length) throw new Error('invalid range');
        let run = this.runs.find(r => r.start === start && r.end === end);
        if (!run) {
          run = { start, end, listOptions: { type: 'NONE' }, indentation: 0 };
          this.runs.push(run);
        }
        run[name] = name === 'fontName' ? resolveFace(value) : value;
      };
    }
    let autoResize;
    Object.defineProperty(node, 'textAutoResize', {
      get() { return autoResize; },
      set(value) {
        autoResize = value;
        if (value === 'HEIGHT') node.height = faults.textNaturalHeight?.(node) ?? node.height;
      },
    });
    let backingFills = [];
    let backingStrokes = [];
    let backingVectorNetwork;
    const clonePaintList = list => (typeof list === 'symbol' || !Array.isArray(list))
      ? list
      : list.map(paint => (paint && typeof paint === 'object' ? { ...paint } : paint));
    Object.defineProperty(node, 'fills', {
      get() { return faults.clonePaints ? clonePaintList(backingFills) : backingFills; },
      set(value) { backingFills = value; },
      enumerable: true, configurable: true,
    });
    Object.defineProperty(node, 'strokes', {
      get() { return faults.clonePaints ? clonePaintList(backingStrokes) : backingStrokes; },
      set(value) { backingStrokes = value; },
      enumerable: true, configurable: true,
    });
    if (type === 'VECTOR') {
      Object.defineProperty(node, 'vectorNetwork', {
        get() {
          if (!faults.clonePaints || !backingVectorNetwork) return backingVectorNetwork;
          return {
            ...backingVectorNetwork,
            regions: backingVectorNetwork.regions?.map(region => ({
              ...region,
              ...(region.fills && { fills: clonePaintList(region.fills) }),
            })),
          };
        },
        set(value) { backingVectorNetwork = value; },
        enumerable: true, configurable: true,
      });
    }
    let fontName = node.fontName;
    Object.defineProperty(node, 'fontName', {
      get() { return fontName; },
      set(value) { fontName = resolveFace(value); },
    });
    if (type === 'VECTOR') {
      let backingVectorPaths;
      Object.defineProperty(node, 'vectorPaths', {
        get() { return backingVectorPaths; },
        set(paths) {
          backingVectorPaths = paths;
          if (!paths || !paths.length) {
            node.vectorNetwork = { vertices: [], segments: [], regions: [] };
            return;
          }
          const [path] = paths;
          const commands = parseVectorPath(path.data);
          const vertices = [], segments = [], loops = [];
          let start, current, loop;
          for (const [command, ...values] of commands) {
            if (command === 'M') {
              start = current = vertices.length;
              vertices.push({ x: values[0], y: values[1] });
              loop = [];
              continue;
            }
            if (command === 'Z') {
              if (current !== start) {
                loop.push(segments.length);
                segments.push({ start: current, end: start });
              }
              loops.push(loop);
              continue;
            }
            const [x, y] = values.slice(-2);
            const end = x === vertices[start].x && y === vertices[start].y ? start : vertices.length;
            const segment = { start: current, end };
            if (command === 'C') {
              segment.tangentStart = { x: values[0] - vertices[current].x, y: values[1] - vertices[current].y };
              segment.tangentEnd = { x: values[2] - x, y: values[3] - y };
            }
            if (end === vertices.length) vertices.push({ x, y });
            loop.push(segments.length);
            segments.push(segment);
            current = end;
          }
          node.vectorNetwork = { vertices, segments, regions: path.windingRule === 'NONE' ? [] : [{
            windingRule: path.windingRule, loops, get fills() { return node.fills; },
          }] };
          const { w, h } = vectorBounds(commands);
          node.resize(w, h);
        },
        enumerable: true,
        configurable: true,
      });
    }
    Object.defineProperty(node, 'children', {
      get() {
        if (type === 'PAGE' && !pageLoaded) {
          throw new Error('Cannot access children on an unloaded page under dynamic-page');
        }
        return backingChildren;
      },
    });
    if (type === 'PAGE') {
      const pageHandlers = new Map();
      node._pageHandlers = pageHandlers;
      node.on = (eventType, callback) => {
        let set = pageHandlers.get(eventType);
        if (!set) { set = new Set(); pageHandlers.set(eventType, set); }
        set.add(callback);
      };
      node.off = (eventType, callback) => {
        pageHandlers.get(eventType)?.delete(callback);
      };
      node._setLoaded = value => { pageLoaded = value; };
      node.loadAsync = async () => {
        if (!pageLoaded) {
          stats.pageLoads++;
          pageLoaded = true;
        }
      };
    }
    nodes.push(node);
    if (parent) parent._children.splice(index, 0, node);
    return node;
  }
  const root = make('DOCUMENT');
  function newPage(name = 'Page ' + (root._children.length + 1), loaded = true) {
    const p = make('PAGE', root);
    p.name = name;
    p.selection = [];
    p._setLoaded(loaded);
    if (loaded) page = p;
    return p;
  }
  newPage('Page 1', true);
  const create = type => {
    stats.creates++;
    return make(type, page);
  };
  const fonts = (fontNames ?? ['Regular', 'Bold', 'Italic'].map(style => ({ family: 'Inter', style })))
    .map(fontName => ({ fontName }));
  const api = {
    mixed,
    editorType: 'figma', mode: 'default', root, ui: { postMessage: send }, viewport: { center: { x: 90, y: 120 } },
    showUI() {}, get currentPage() { return page; },
    on(type, callback) {
      let set = handlers.get(type);
      if (!set) { set = new Set(); handlers.set(type, set); }
      set.add(callback);
    },
    off(type, callback) {
      handlers.get(type)?.delete(callback);
    },
    createFrame: () => create('FRAME'), createSection: () => create('SECTION'), createRectangle: () => create('RECTANGLE'),
    createLine: () => create('LINE'), createEllipse: () => create('ELLIPSE'), createText: () => create('TEXT'), createVector: () => create('VECTOR'),
    async listAvailableFontsAsync() { stats.fontsLists++; return fonts; },
    async loadFontAsync(font) {
      stats.loads.push(font);
      if (faults.load) await faults.load(font);
    },
    createImage(bytes) {
      stats.imageCalls++;
      const png = bytes[0] !== 255;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const { width, height } = imageDimensions?.(bytes) ??
        (png ? { width: view.getUint32(16), height: view.getUint32(20) } : { width: 17, height: 13 });
      const hash = 'mock-image-' + stats.imageCalls;
      const image = { hash, getSizeAsync: async () => ({ width: width + (faults.imageSize || 0), height }),
        getBytesAsync: async () => bytes };
      images.set(hash, image);
      return image;
    },
    getImageByHash: hash => images.get(hash),
    group(children, parent) {
      stats.creates++;
      const first = parent.children.indexOf(children[0]);
      const group = make('GROUP', parent, first);
      group.blendMode = 'PASS_THROUGH';
      for (const child of children) group.appendChild(child);
      return group;
    },
    async loadAllPagesAsync() {
      for (const p of root.children) await p.loadAsync();
    },
    commitUndo() {
      if (faults.undo) throw new Error('commit failure');
      stats.commits++;
    },
  };
  const fireApi = (event, payload) => {
    for (const cb of [...(handlers.get(event) ?? [])]) cb(payload);
  };
  return {
    api, nodes, faults, stats, emit: (event, payload) => fireApi(event, payload),
    emitNodeChange(changes = [], targetPage = page) {
      const event = { nodeChanges: changes };
      for (const cb of [...(targetPage?._pageHandlers?.get('nodechange') ?? [])]) cb(event);
    },
    emitStyleChange(changes = []) {
      fireApi('stylechange', { styleChanges: changes });
    },
    sentinel() { return make('FRAME', page); },
    select(nodes) { page.selection = nodes; fireApi('selectionchange'); },
    changePage() { newPage(); fireApi('currentpagechange'); },
    addPage(name, loaded = false) { return newPage(name, loaded); },
    moveToPage(node, targetPage) {
      if (node.parent) node.parent._children.splice(node.parent._children.indexOf(node), 1);
      node.parent = targetPage;
      targetPage._children.push(node);
    },
  };
}
