// Original parametric sculpture, orthographic point rasterizer.
const { sin, cos, hypot, PI } = Math,
  N = 2000,
  data = new Uint8ClampedArray(N * N * 4),
  zbuf = new Float32Array(N * N).fill(-9999)
let seed = 123
function rand() {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
function point(t) {
  const r = 410 + 185 * cos(3 * t),
    a = 2 * t + 0.45
  return [r * cos(a) * 1.25, r * sin(a) * 0.78, 350 * sin(3 * t)]
}
const norm = (v) => v.map((x) => x / hypot(...v)),
  cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x]
for (let i = 0; i < N * N; i++) {
  let g = Math.exp(-(((i % N) - 1100) ** 2 + (i / N - 1100) ** 2) / 560000)
  data.set([10 + 36 * g, 9 + 12 * g, 21 + 73 * g, 255], i * 4)
}
for (let j = 0; j < 12500; j++) {
  let t = (j * 2 * PI) / 12500,
    p = point(t),
    v = norm(point(t + 0.0001).map((x, i) => x - p[i])),
    u = norm(cross(v, [0, 0, 1])),
    w = cross(v, u),
    r = 194 + 31 * cos(5 * t) + 7 * sin(178 * t)
  for (let k = 0; k < 1550; k++) {
    let a = (k * 2 * PI) / 1550,
      c = cos(a),
      s = sin(a),
      x = c * u[0] + s * w[0],
      y = c * u[1] + s * w[1],
      z = c * u[2] + s * w[2]
    let X = Math.round(1000 + p[0] + r * x),
      Y = Math.round(1080 + p[1] + r * y),
      Z = p[2] + r * z
    if (X < 0 || X >= N - 1 || Y < 0 || Y >= N - 1) continue
    let h = 0.24 * cos(178 * t),
      l = (x - h * v[0]) * 0.42 - (y - h * v[1]) * 0.74 + (z - h * v[2]) * 0.48
    let b = 0.5 + 0.5 * cos(l * 7 + t * 4),
      glow = Math.exp(-(((l - 0.72) * 11) ** 2)) + Math.exp(-(((l + 0.31) * 19) ** 2)),
      f = 0.69 + Z / 1650,
      pink = 0.5 + 0.5 * cos(a * 3 + 5 * t),
      rim = Math.max(0, 1 - Math.abs(z)) ** 5
    let R = f * (48 + 140 * pink + 25 * l + 60 * rim + 190 * glow),
      G = f * (46 + 95 * (1 - pink) + 55 * l + 120 * rim + 210 * glow),
      B = f * (223 + 44 * l + 120 * glow)
    let m = 0.35 + 0.75 * b + glow * 0.6
    for (let o of [0, 1, N, N + 1]) {
      let i = Y * N + X + o
      if (zbuf[i] >= Z) continue
      zbuf[i] = Z
      data[i * 4] = R * m
      data[i * 4 + 1] = G * m
      data[i * 4 + 2] = B * m
    }
  }
}
for (let i = 0; i < data.length; i += 4) {
  let g = (rand() - 0.5) * 16
  for (let j = 0; j < 3; j++) data[i + j] += g
}
;(async () => {
  let b = await require('playwright').chromium.launch(),
    p = await b.newPage({ viewport: { width: 520, height: 520 } })
  let src = await p.evaluate((s) => {
    let c = document.createElement('canvas')
    c.width = c.height = 2000
    c.getContext('2d').putImageData(
      new ImageData(
        Uint8ClampedArray.from(atob(s), (x) => x.charCodeAt(0)),
        2000,
      ),
      0,
      0,
    )
    document.body.style.margin = 0
    c.style.width = '520px'
    document.body.append(c)
    return c.toDataURL('image/jpeg', 0.92)
  }, Buffer.from(data).toString('base64'))
  require('fs').writeFileSync('art.jpg', Buffer.from(src.split(',')[1], 'base64'))
  await p.screenshot({ path: '.inputs/test.jpg' })
  await b.close()
})()
