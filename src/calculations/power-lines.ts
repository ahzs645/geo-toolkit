import { distanceKm } from './geo.js'

export type LinePosition = [number, number]
export type LineVertex = [number, number, number]
export interface Support {
  /** Ordered along a single connected path, in GeoJSON longitude/latitude order. */
  point: LinePosition
  design: 'delta' | 'lattice' | 'pole'
  height: number
  /** [right of centre, above base] in metres, ordered by wire identity. */
  attachments: LinePosition[]
  /** One drop below the endpoint chord per outgoing wire. Omit for a break. */
  sag?: number[]
}
export interface PowerSegment {
  a: LineVertex
  b: LineVertex
  /** Support index or the first support of a span. */
  index: number
  part: 'structure' | 'brace' | 'insulator' | 'wire'
  /** Additional detail for solid models. Part and band retain their map semantics. */
  detail?: 'arm' | 'disc'
  band?: number
}

const rad = Math.PI / 180
function course(a: LinePosition, b: LinePosition) {
  return Math.atan2((b[0] - a[0]) * Math.cos(((a[1] + b[1]) * rad) / 2), b[1] - a[1])
}

/** Local spans. The last support looks down the final span in the travel direction. */
export function powerRoute(supports: Support[]) {
  let metres = 0
  return supports.map((s, i) => {
    const prev = supports[i - 1],
      next = supports[i + 1]
    const [lon, lat] = s.point
    if (
      !Number.isFinite(lon) ||
      !Number.isFinite(lat) ||
      Math.abs(lon) > 180 ||
      Math.abs(lat) >= 90 ||
      !Number.isFinite(s.height) ||
      s.height <= 0 ||
      !s.attachments.length ||
      s.attachments.some(([x, h]) => !Number.isFinite(x) || !Number.isFinite(h) || h < 0 || h > s.height)
    )
      throw new RangeError('Invalid support at ' + i)
    if (
      s.sag &&
      (!next ||
        s.sag.length !== s.attachments.length ||
        next.attachments.length !== s.sag.length ||
        s.sag.some((v) => !Number.isFinite(v) || v < 0))
    )
      throw new RangeError('Check wire correspondence at ' + i)
    if (prev) {
      const length = distanceKm(prev.point, s.point) * 1000
      if (length < 0.1 || Math.abs(prev.point[0] - lon) > 180)
        throw new RangeError('Duplicate support or unwrapped crossing at ' + i)
      metres += length
    }
    const incoming = prev ? course(prev.point, s.point) : undefined
    const heading = next ? course(s.point, next.point) : (incoming ?? 0)
    const from = incoming ?? heading
    const axis = from + Math.atan2(Math.sin(heading - from), Math.cos(heading - from)) / 2
    return { ...s, metres, axis, bearing: heading / rad, span: next ? distanceKm(s.point, next.point) * 1000 : null }
  })
}
export type PowerRoute = ReturnType<typeof powerRoute>

/** Camera target and bearing for a specific span. Host owns duration, pitch and padding. */
export function spanView(route: PowerRoute, index: number, t = 0.5, across = false) {
  const a = route[index],
    b = route[index + 1]
  if (!a || !b || !Number.isFinite(t) || t < 0 || t > 1) throw new RangeError('Invalid span or fraction')
  const center: LinePosition = [a.point[0] + (b.point[0] - a.point[0]) * t, a.point[1] + (b.point[1] - a.point[1]) * t]
  return { center, bearing: a.bearing + (across ? 90 : 0) }
}

export function wireElevation(start: number, end: number, sag: number, t: number) {
  return start + (end - start) * t - 4 * sag * t * (1 - t)
}

/** Draw-ready line pairs. Missing terrain breaks the route. Scale affects display only. */
export function powerGeometry(
  route: PowerRoute,
  ground: readonly (number | null)[],
  options: {
    scale?: number
    detailed?: boolean
    sections?: number
    /** Map scaled offsets (metres) to horizontal coordinates. Elevation stays on Z. */
    project?: (index: number, right: number, forward: number) => LinePosition
  } = {},
) {
  const { scale = 1, detailed = true, sections = 24 } = options
  if (!(scale > 0) || !Number.isFinite(scale) || !Number.isInteger(sections) || sections < 2 || sections > 1024)
    throw new RangeError('Invalid geometry resolution')
  const lines: PowerSegment[] = []
  let previous: LineVertex[] | undefined
  route.forEach(({ point: [lon, lat], axis, height: h, design, attachments }, index) => {
    const z0 = ground[index]
    if (z0 == null || !Number.isFinite(z0)) {
      previous = undefined
      return
    }
    const cos = Math.cos(axis),
      sin = Math.sin(axis)
    const pos = (x: number, y: number, z: number): LineVertex =>
      options.project
        ? [...options.project(index, x * scale, y * scale), z0 + z * scale]
        : [
            lon + ((cos * x + sin * y) * scale) / (111195 * Math.cos(lat * rad)),
            lat + ((-sin * x + cos * y) * scale) / 111195,
            z0 + z * scale,
          ]
    function add(
      a: LineVertex,
      b: LineVertex,
      part: PowerSegment['part'] = 'structure',
      detail?: PowerSegment['detail'],
    ) {
      lines.push({ a, b, index, part, detail })
    }
    const armMember = (a: LineVertex, b: LineVertex, part: 'structure' | 'brace' = 'structure') =>
      add(a, b, part, 'arm')
    const reach = Math.max(...attachments.map(([x]) => Math.abs(x)), h * 0.04)
    // A square truss between two arbitrary levels. Each leg has four faces.
    function truss(x0: number, z0: number, r0: number, x1: number, z1: number, r1: number, bays: number) {
      const steps = detailed ? bays : 1
      let last: LineVertex[] = []
      for (let j = 0; j <= steps; j++) {
        const t = j / steps,
          r = r0 + t * (r1 - r0),
          x = x0 + t * (x1 - x0),
          z = z0 + t * (z1 - z0)
        const corners = [pos(x - r, -r, z), pos(x + r, -r, z), pos(x + r, r, z), pos(x - r, r, z)]
        if (j)
          for (let k = 0; k < 4; k++) {
            const m = (k + 1) % 4
            add(last[k], corners[k])
            if (detailed) {
              add(corners[k], corners[m], 'brace')
              add(last[k], corners[m], 'brace')
              add(last[m], corners[k], 'brace')
            }
          }
        last = corners
      }
    }
    if (design === 'delta') {
      const top = h * 0.93
      for (const sign of [-1, 1]) {
        truss(sign * h * 0.018, 0, h * 0.014, sign * reach * 0.56, top, h * 0.029, 9)
        const peak = pos(sign * reach * 0.6, 0, h)
        armMember(pos(sign * reach, 0, top), peak)
        armMember(peak, pos(0, 0, top + h * 0.04))
        if (detailed) armMember(pos(sign * reach * 0.55, 0, top), peak, 'brace')
      }
      for (const side of [-1, 1]) {
        const arm = (x: number, z: number) => pos(x, side * h * 0.018, z)
        armMember(arm(-reach, top), arm(reach, top))
        armMember(arm(-reach, top + h * 0.04), arm(reach, top + h * 0.04))
        if (detailed)
          for (let j = 0; j < 16; j++) {
            const x = (j / 8 - 1) * reach
            armMember(arm(x, top), arm(x + reach / 8, top + h * 0.04), 'brace')
            armMember(arm(x, top), arm(x, top + h * 0.04), 'brace')
          }
      }
    } else if (design === 'pole') {
      add(pos(0, 0, 0), pos(0, 0, h))
    } else {
      truss(0, 0, h * 0.098, 0, h * 0.59, h * 0.032, 6)
      truss(0, h * 0.59, h * 0.032, 0, h * 0.95, h * 0.016, 5)
    }
    const tips = attachments.map(([x, z]) => {
      const tip = pos(x, 0, z)
      const level = design === 'delta' ? Math.max(z, h * 0.93) : Math.min(h, z + (design === 'pole' ? 0 : h * 0.068))
      const joint = pos(x, 0, level)
      if (design === 'delta') {
        armMember(pos(x, -h * 0.018, level), pos(x, h * 0.018, level))
      } else if (x !== 0) {
        armMember(pos(0, 0, Math.min(level, h * 0.95)), joint)
        if (design === 'lattice')
          for (const s of [-1, 1]) armMember(pos(0, s * h * 0.02, level - h * 0.086), joint, 'brace')
      }
      if (level > z) {
        add(joint, tip, 'insulator')
        if (detailed)
          for (let n = 1; n <= 6; n++) {
            const y = z + ((level - z) * n) / 7
            add(pos(x - 0.32, 0, y), pos(x + 0.32, 0, y), 'insulator', 'disc')
          }
      }
      return tip
    })
    const sag = route[index - 1]?.sag
    if (previous && sag) {
      for (const [band, from] of previous.entries()) {
        const to = tips[band]
        let a = from
        for (let j = 1; j <= sections; j++) {
          const t = j / sections
          const b: LineVertex =
            j === sections
              ? to
              : [
                  from[0] + t * (to[0] - from[0]),
                  from[1] + t * (to[1] - from[1]),
                  wireElevation(from[2], to[2], sag[band] * scale, t),
                ]
          lines.push({ a, b, band, index: index - 1, part: 'wire' })
          a = b
        }
      }
    }
    previous = tips
  })
  return lines
}
