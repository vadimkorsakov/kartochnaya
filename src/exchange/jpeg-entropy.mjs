import { fail } from './data.mjs';

// Validate the entire Huffman scan. Progressive refinement only needs to know
// which coefficients are already nonzero. No RGB or coefficient planes are allocated.
export function jpegEntropyVerifier(path) {
  const bad = () => fail('image.pixels', path);
  let frameState, work = 0;
  return (bytes, start, end, frame, scan, restart, tables) => {
    const { ids, first, last, high, low } = scan;
    if (!frameState) {
      const components = [...frame.components.values()];
      const maxH = Math.max(...components.map(c => c.h));
      const maxV = Math.max(...components.map(c => c.v));
      const cols = Math.ceil(frame.width / (maxH * 8));
      const rows = Math.ceil(frame.height / (maxV * 8));
      frameState = { cols, rows, components: new Map() };
      let memory = 0;
      for (const [id, { h, v }] of frame.components) {
        const stride = cols * h;
        const masks = 2 * stride * rows * v;
        memory += 4 * masks;
        if (memory > 32 * 1024 ** 2) fail('limit.exceeded', path, 'jpegMemory');
        frameState.components.set(id, {
          h, v, stride, w: Math.ceil(frame.width * h / (maxH * 8)),
          height: Math.ceil(frame.height * v / (maxV * 8)),
          masks: frame.progressive ? new Uint32Array(masks) : undefined,
          levels: new Int8Array(64).fill(-1),
        });
      }
    }
    const parts = ids.map(({ id, dc, ac }) => ({
      ...frameState.components.get(id), dc: tables.get(dc), ac: tables.get(16 + ac),
    }));
    for (const { levels } of parts) {
      if (first && levels[0] < 0) bad();
      for (let k = first; k <= last; k++) {
        if (levels[k] !== (high ? high : -1)) bad();
        levels[k] = low;
      }
    }
    const { cols, rows } = frameState;
    const single = parts.length === 1;
    const units = single ? parts[0].w * parts[0].height : cols * rows;
    work += units * (last - first + 1) * (single ? 1 : parts.reduce((n, c) => n + c.h * c.v, 0));
    if (work > 256 * 1024 ** 2) fail('limit.exceeded', path, 'jpegWork');
    let at = start, left = 0, data = 0, eob = 0;
    const bit = () => {
      if (!left) {
        if (at >= end) bad();
        data = bytes[at++];
        if (data === 255 && bytes[at++] !== 0) bad();
        left = 8;
      }
      return (data >>> --left) & 1;
    };
    const bits = n => {
      let value = 0;
      while (n--) value = value * 2 + bit();
      return value;
    };
    const symbol = table => {
      let code = 0;
      for (const { firstCode, count, values } of table) {
        code = code * 2 + bit();
        if (code >= firstCode && code < firstCode + count) return values[code - firstCode];
      }
      bad();
    };
    const padding = () => {
      if (eob || (data & ((1 << left) - 1)) !== (1 << left) - 1) bad();
      left = 0;
    };
    const block = ({ dc, ac, masks }, index) => {
      if (!first) {
        if (high) bit();
        else {
          const n = symbol(dc);
          if (n > 11) bad();
          bits(n);
        }
        if (!last) return;
      }
      const used = k => masks && (masks[2 * index + (k >>> 5)] & (1 << (k & 31)));
      let k = first || 1;
      while (!eob && k <= last) {
        const rs = symbol(ac);
        let zeros = rs >>> 4;
        const n = rs & 15;
        if (!n && zeros < 15) {
          if (!frame.progressive && zeros) bad();
          eob = frame.progressive ? (1 << zeros) + bits(zeros) : 1;
          break;
        }
        if (n > (high ? 1 : 10)) bad();
        if (!high) bits(n);
        else if (n) bit(); // sign of the newly nonzero coefficient
        while (k <= last) {
          if (high && used(k)) bit();
          else if (zeros-- === 0) break;
          k++;
        }
        if (k > last) bad();
        if (n && masks) masks[2 * index + (k >>> 5)] |= 1 << (k & 31);
        k++;
      }
      if (eob) {
        if (high) while (k <= last) {
          if (used(k)) bit();
          k++;
        }
        eob--;
      }
    };
    let nextRestart = 0;
    for (let unit = 0; unit < units; unit++) {
      if (restart && unit && unit % restart === 0) {
        padding();
        if (bytes[at++] !== 255) bad();
        while (at < end && bytes[at] === 255) at++;
        if (bytes[at++] !== 0xd0 + nextRestart) bad();
        nextRestart = (nextRestart + 1) % 8;
      }
      if (single) {
        const part = parts[0];
        block(part, Math.floor(unit / part.w) * part.stride + unit % part.w);
      } else {
        for (const part of parts) {
          const x = unit % cols * part.h, y = Math.floor(unit / cols) * part.v;
          for (let row = 0; row < part.v; row++) {
            for (let col = 0; col < part.h; col++) block(part, (y + row) * part.stride + x + col);
          }
        }
      }
    }
    padding();
    if (at !== end) bad();
  };
}
