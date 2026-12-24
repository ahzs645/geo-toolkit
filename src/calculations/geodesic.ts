/** Lengths and areas on the WGS 1984 ellipsoid, from longitude and latitude. `geo.ts` has the quicker sphere. */
export type LngLat = [lng: number, lat: number]
const rad = Math.PI / 180
// WGS 1984.
const a = 6378137
const f = 1 / 298.257223563
const b = a * (1 - f)

/** Geodesic length in metres between two places (Vincenty's inverse formula). */
export function geodesicDistance([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const L = (lng2 - lng1) * rad
  const u1 = Math.atan((1 - f) * Math.tan(lat1 * rad))
  const u2 = Math.atan((1 - f) * Math.tan(lat2 * rad))
  const [s1, c1, s2, c2] = [Math.sin(u1), Math.cos(u1), Math.sin(u2), Math.cos(u2)]
  let lambda = L
  for (let i = 0; i < 100; i++) {
    const sin = Math.hypot(c2 * Math.sin(lambda), c1 * s2 - s1 * c2 * Math.cos(lambda))
    if (!sin) return 0
    const cos = s1 * s2 + c1 * c2 * Math.cos(lambda)
    const sigma = Math.atan2(sin, cos)
    const alpha = (c1 * c2 * Math.sin(lambda)) / sin
    const square = 1 - alpha * alpha
    const middle = square ? cos - (2 * s1 * s2) / square : 0
    const C = (f / 16) * square * (4 + f * (4 - 3 * square))
    const next = L + (1 - C) * f * alpha * (sigma + C * sin * (middle + C * cos * (2 * middle * middle - 1)))
    if (Math.abs(next - lambda) < 1e-12) {
      const u = (square * (a * a - b * b)) / (b * b)
      const A = 1 + (u / 16384) * (4096 + u * (u * (320 - 175 * u) - 768))
      const B = (u / 1024) * (256 + u * (u * (74 - 47 * u) - 128))
      const delta =
        B *
        sin *
        (middle +
          (B / 4) *
            (cos * (2 * middle * middle - 1) - (B / 6) * middle * (4 * sin * sin - 3) * (4 * middle * middle - 3)))
      return b * A * (sigma - delta)
    }
    lambda = next
  }
  return NaN
}
/** The area in square metres inside a ring, on the sphere that has the ellipsoid's surface. */
export function geodesicRingArea(ring: readonly LngLat[]): number {
  const e = Math.sqrt(f * (2 - f))
  const q = (lat: number) => {
    const s = Math.sin(lat * rad)
    return (1 - e * e) * (s / (1 - e * e * s * s) + Math.atanh(e * s) / e)
  }
  const pole = q(90)
  const surface = (a * a * pole) / 2
  let sum = 0
  ring.forEach(([lng1, lat1], i) => {
    const [lng2, lat2] = ring[(i + 1) % ring.length]
    sum += (lng2 - lng1) * rad * (2 + q(lat1) / pole + q(lat2) / pole)
  })
  return Math.abs((sum * surface) / 2)
}
/** Metres along a line. */
export const geodesicLength = (points: readonly LngLat[]) =>
  points.slice(1).reduce((sum, p, i) => sum + geodesicDistance(points[i], p), 0)
