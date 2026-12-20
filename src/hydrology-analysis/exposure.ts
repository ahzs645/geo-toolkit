import { cellCenter, type Drainage, type LocalPoint } from './drainage.js'

/** One point or a continuous polyline. Split multipart assets before calling. */
export interface InfrastructureAsset {
  id: string
  path: readonly LocalPoint[]
}
function cross(x: number, y: number, u: number, v: number) {
  return x * v - y * u
}
const tolerance = 1e-9
/** Parameters of the intersection along the asset. Report collinear overlaps
 * separately so a road following a river does not become dozens of crossings. */
function intersect(a: LocalPoint, b: LocalPoint, c: LocalPoint, d: LocalPoint) {
  const x = b[0] - a[0],
    y = b[1] - a[1],
    u = d[0] - c[0],
    v = d[1] - c[1]
  const p = c[0] - a[0],
    q = c[1] - a[1],
    den = cross(x, y, u, v)
  if (Math.abs(den) <= tolerance * Math.hypot(x, y) * Math.hypot(u, v)) {
    if (Math.abs(cross(p, q, x, y)) > tolerance * Math.hypot(x, y)) return null
    const t = (p * x + q * y) / (x * x + y * y),
      s = t + (u * x + v * y) / (x * x + y * y)
    const start = Math.max(0, Math.min(t, s)),
      end = Math.min(1, Math.max(t, s))
    return end < start - tolerance ? null : { t: start, overlap: end - start > tolerance }
  }
  const t = cross(p, q, u, v) / den,
    s = cross(p, q, x, y) / den
  return Math.min(t, s) < -tolerance || Math.max(t, s) > 1 + tolerance ? null : { t, overlap: false }
}

/** Walk the asset between consecutive cell gridlines. Depth and length are
 * terrain intersections only. A dry bridge deck can stand over wet ground. */
export function screenInfrastructure(
  flow: Drainage,
  assets: readonly InfrastructureAsset[],
  depthM?: ArrayLike<number>,
) {
  const { grid, order, next } = flow
  const { cellM: step, width: w, height: h } = grid
  if (depthM) {
    if (depthM.length !== w * h) throw new Error('Depth must have the same grid as drainage.')
    for (let i = 0; i < depthM.length; i++)
      if (depthM[i] < 0 || !Number.isFinite(depthM[i])) throw new Error('Invalid depth.')
  }
  const ids = new Set<string>()
  return assets.map(({ id, path }) => {
    if (!id?.trim() || ids.has(id) || !path.length || path.some((p) => p.length !== 2 || !p.every(Number.isFinite)))
      throw new Error('Check asset coordinates and unique IDs.')
    ids.add(id)
    const crossings: LocalPoint[] = []
    let followsStream = false,
      lengthM = 0,
      assessedM = 0,
      wetLengthM = 0,
      maxDepthM = 0,
      covered = false
    const cell = (x: number, y: number) =>
      x >= 0 && y >= 0 && x < w * step && y < h * step ? Math.floor(y / step) * w + Math.floor(x / step) : -1
    function sample(x: number, y: number, length: number) {
      const i = cell(x, y)
      if (i < 0 || next[i] === -2) return
      covered = true
      assessedM += length
      if (depthM && depthM[i] > 0) {
        maxDepthM = Math.max(maxDepthM, depthM[i])
        wetLengthM += length
      }
    }
    if (path.length === 1) sample(path[0][0], path[0][1], 0)
    for (let k = 1; k < path.length; k++) {
      const a = path[k - 1],
        b = path[k],
        dx = b[0] - a[0],
        dy = b[1] - a[1],
        len = Math.hypot(dx, dy)
      if (!len) continue
      lengthM += len
      const stops = [0, 1]
      function cut(start: number, delta: number, size: number) {
        if (!delta) return
        const end = start + delta
        const first = Math.max(0, Math.ceil(Math.min(start, end) / step))
        const last = Math.min(size, Math.floor(Math.max(start, end) / step))
        for (let i = first; i <= last; i++) {
          const t = (i * step - start) / delta
          if (t > 0 && t < 1) stops.push(t)
        }
      }
      cut(a[0], dx, w)
      cut(a[1], dy, h)
      stops.sort((x, y) => x - y)
      const candidates = new Set<number>()
      for (let j = 1; j < stops.length; j++) {
        if (stops[j] === stops[j - 1]) continue
        const t = (stops[j] + stops[j - 1]) / 2,
          x = a[0] + t * dx,
          y = a[1] + t * dy
        sample(x, y, len * (stops[j] - stops[j - 1]))
        // Each D8 edge can reach only the eight neighbouring cells.
        const col = Math.floor(x / step),
          row = Math.floor(y / step)
        for (let r = Math.max(row - 1, 0); r <= Math.min(h - 1, row + 1); r++) {
          for (let c = Math.max(col - 1, 0); c <= Math.min(w - 1, col + 1); c++) {
            const i = r * w + c
            if (order[i] && next[i] >= 0) candidates.add(i)
          }
        }
      }
      for (const i of candidates) {
        const hit = intersect(a, b, cellCenter(grid, i), cellCenter(grid, next[i]))
        if (!hit) continue
        if (hit.overlap) {
          followsStream = true
          continue
        }
        const x = a[0] + hit.t * dx,
          y = a[1] + hit.t * dy
        if (!crossings.some((p) => Math.hypot(p[0] - x, p[1] - y) < 1e-6)) crossings.push([x, y])
      }
    }
    if (path.length > 1 && !lengthM) throw new Error('Zero-length infrastructure line.')
    return {
      id,
      crossings,
      followsStream,
      lengthM,
      assessedM,
      coverage: !covered ? 'outside' : lengthM - assessedM > 1e-6 ? 'partial' : 'complete',
      maxDepthM: depthM && covered ? maxDepthM : null,
      wetLengthM: depthM && covered && lengthM ? wetLengthM : null,
    }
  })
}
