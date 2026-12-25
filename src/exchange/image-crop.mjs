const radians = Math.PI / 180;
const minimumZoom = .02;
const maximumZoom = 20;
const coverScale = (w, h, { width, height }) => Math.max(w / width, h / height);

/** Maps normalized image coordinates to normalized layer coordinates. */
export function cropTransform(crop, frame, asset) {
  const { w, h, dx = 0, dy = 0 } = frame;
  const scale = crop.mode === 'fit'
    ? Math.min(crop.w / asset.width, crop.h / asset.height)
    : coverScale(crop.w, crop.h, asset) * Math.max(minimumZoom, Math.min(maximumZoom, crop.zoom));
  const dw = asset.width * scale, dh = asset.height * scale;
  const sine = Math.sin(crop.rotation * radians), cosine = Math.cos(crop.rotation * radians);
  const a = cosine * dw * (crop.flipX ? -1 : 1), b = -sine * dh * (crop.flipY ? -1 : 1);
  const c = sine * dw * (crop.flipX ? -1 : 1), d = cosine * dh * (crop.flipY ? -1 : 1);
  const x = crop.w * (.5 + crop.x / 100) - dx, y = crop.h * (.5 + crop.y / 100) - dy;
  return [[a / w, b / w, (x - (a + b) / 2) / w], [c / h, d / h, (y - (c + d) / 2) / h]];
}

export function cropFields(matrix, w, h, asset) {
  const [[a, b, x], [c, d, y]] = matrix;
  // Normalize into screenshot pixels per source pixel before comparing axes.
  const u = a * w / asset.width, v = c * h / asset.width;
  const p = b * w / asset.height, q = d * h / asset.height;
  const horizontal = Math.hypot(u, v), vertical = Math.hypot(p, q);
  const scale = (horizontal + vertical) / 2;
  const zoom = scale / coverScale(w, h, asset);
  const tolerance = 1e-3;
  if (!Number.isFinite(zoom) || scale <= 0 || zoom < minimumZoom * (1 - tolerance) || zoom > maximumZoom * (1 + tolerance) ||
      Math.abs(horizontal - vertical) > tolerance * scale || Math.abs(u * p + v * q) > tolerance * scale ** 2) return;
  return {
    cropX: (x + (a + b) / 2 - .5) * 100,
    cropY: (y + (c + d) / 2 - .5) * 100,
    cropZoom: Math.max(minimumZoom, Math.min(maximumZoom, zoom)),
    cropRotation: Math.atan2(v, u) / radians,
    cropFlipY: u * q - v * p < 0,
  };
}
