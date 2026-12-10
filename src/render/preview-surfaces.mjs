// Buffers belong to the current editor document. Eviction releases the canvas's
// backing store explicitly, including on browsers with delayed garbage collection.
export function createPreviewSurfaces(maxBytes) {
  const cached = new Map();
  let bytes = 0;
  function drop(key) {
    const entry = cached.get(key);
    if (!entry) return;
    cached.delete(key);
    bytes -= entry.bytes;
    entry.canvas.width = entry.canvas.height = 0;
  }
  return {
    read(key, signature, render) {
      const current = cached.get(key);
      if (current?.signature === signature) {
        cached.delete(key);
        cached.set(key, current);
        return current.canvas;
      }
      drop(key);
      const canvas = render();
      const size = canvas.width * canvas.height * 4;
      if (size > maxBytes) return canvas;
      for (const oldKey of cached.keys()) {
        if (bytes + size <= maxBytes) break;
        drop(oldKey);
      }
      bytes += size;
      cached.set(key, { signature, canvas, bytes: size });
      return canvas;
    },
    clear() {
      for (const key of cached.keys()) drop(key);
    },
  };
}
