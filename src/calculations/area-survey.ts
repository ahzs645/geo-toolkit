/** Plans a flight over a drawn area: camera spacing, lines cut to the area, and as many batteries as it takes. */
import { bearingTo, lineLength, metresBetween, pointOnBearing, type CorridorPoint } from './corridor-geometry.js'
import type { MissionPhase } from './mission-plan.js'

type Point = readonly [lng: number, lat: number]
type Flat = [x: number, y: number]

export interface SurveyCamera {
  /** Sensor size across the flight and along it, millimetres. */
  sensorMm: readonly [across: number, along: number]
  focalMm: number
  /** Pixels across the flight and along it. */
  pixels: readonly [across: number, along: number]
}
export interface CameraPlan {
  /** Ground covered by one pixel, metres. */
  pixelM: number
  /** Ground covered by one picture, metres across and along the flight. */
  footprint: [across: number, along: number]
  /** Metres between flight lines. */
  spacing: number
  /** Metres between pictures. */
  interval: number
}

/** Spacing of lines and pictures for a height above ground and the overlaps wanted, 0 to under 1. Flat ground. */
export function cameraPlan(
  camera: SurveyCamera,
  height: number,
  overlap: { side: number; forward: number },
): CameraPlan {
  if (!(height > 0)) throw new RangeError('Height above ground must be over 0')
  if (![overlap.side, overlap.forward].every((share) => share >= 0 && share < 1))
    throw new RangeError('Overlap must be from 0 to under 1')
  const footprint = camera.sensorMm.map((size) => (size / camera.focalMm) * height) as [number, number]
  return {
    pixelM: footprint[0] / camera.pixels[0],
    footprint,
    spacing: footprint[0] * (1 - overlap.side),
    interval: footprint[1] * (1 - overlap.forward),
  }
}

/** Metres between lines for a scanner that sees `degrees` from side to side. */
export function scannerSpacing(height: number, degrees: number, overlap: number): number {
  if (!(height > 0) || !(degrees > 0 && degrees < 180) || !(overlap >= 0 && overlap < 1))
    throw new RangeError('Expected a height over 0, an angle under 180 and an overlap under 1')
  return 2 * height * Math.tan((degrees * Math.PI) / 360) * (1 - overlap)
}

/** The ring without its repeated last point. */
const open = (ring: readonly Point[]): readonly Point[] => {
  const last = ring[ring.length - 1]
  return ring.length > 1 && last[0] === ring[0][0] && last[1] === ring[0][1] ? ring.slice(0, -1) : ring
}
const METRES = (6_371_008.8 * Math.PI) / 180
function plane(origin: Point) {
  const east = METRES * Math.cos((origin[1] * Math.PI) / 180)
  return {
    flat: ([lng, lat]: Point): Flat => [(lng - origin[0]) * east, (lat - origin[1]) * METRES],
    back: ([x, y]: Flat): CorridorPoint => [origin[0] + x / east, origin[1] + y / METRES],
  }
}

/** Square metres inside a ring of a few kilometres. */
export function areaOf(ring: readonly Point[]): number {
  const points = open(ring)
  if (points.length < 3) return 0
  const { flat } = plane(points[0])
  const at = points.map(flat)
  return (
    Math.abs(at.reduce((sum, [x, y], i) => sum + x * at[(i + 1) % at.length][1] - at[(i + 1) % at.length][0] * y, 0)) /
    2
  )
}

/** True when no two sides of the ring cross. */
export function isSimpleRing(ring: readonly Point[]): boolean {
  const points = open(ring)
  if (points.length < 3) return false
  const { flat } = plane(points[0])
  const at = points.map(flat)
  const turn = (a: Flat, b: Flat, c: Flat) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  for (let i = 0; i < at.length; i++)
    for (let j = i + 2; j < at.length; j++) {
      if (i === 0 && j === at.length - 1) continue
      const [a, b, c, d] = [at[i], at[i + 1], at[j], at[(j + 1) % at.length]]
      if (turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0) return false
    }
  return true
}

/** The bearing, 0 to 180, along which an area is narrowest across: the fewest lines and turns. */
export function bestBearing(ring: readonly Point[]): number {
  const points = open(ring)
  if (points.length < 3) throw new RangeError('Expected at least three corners')
  const { flat } = plane(points[0])
  const at = points.map(flat)
  let [best, least] = [0, Infinity]
  // The narrowest strip that holds a shape lies along a side of its hull, and every hull side joins two corners.
  for (let i = 0; i < at.length; i++)
    for (let j = i + 1; j < at.length; j++) {
      const [dx, dy] = [at[j][0] - at[i][0], at[j][1] - at[i][1]]
      const length = Math.hypot(dx, dy)
      if (length < 1e-6) continue
      const offsets = at.map(([x, y]) => (x * dy - y * dx) / length)
      const width = Math.max(...offsets) - Math.min(...offsets)
      if (width < least - 1e-6) [best, least] = [(Math.atan2(dx, dy) * 180) / Math.PI, width]
    }
  return ((best % 180) + 180) % 180
}

export interface AreaSurvey {
  /** Every line and the turns between them, in flying order. */
  route: CorridorPoint[]
  /** The lines alone, each inside the area. */
  lines: CorridorPoint[][]
  bearing: number
  /** Metres between neighbouring lines. */
  spacing: number
}

/**
 * Back-and-forth lines over an area of any simple shape, from the end nearest `start`. Lines are at most `spacing`
 * apart and stop at the edge. Where a dent cuts a line in two, the turn between the parts crosses outside the area.
 */
export function surveyArea(
  ring: readonly Point[],
  { spacing, bearing = bestBearing(ring), start }: { spacing: number; bearing?: number; start?: Point },
): AreaSurvey {
  if (!(spacing > 0)) throw new RangeError('Line spacing must be over 0')
  if (!isSimpleRing(ring)) throw new RangeError('The sides of the area must not cross')
  const points = open(ring)
  const { flat, back } = plane(points[0])
  const angle = (bearing * Math.PI) / 180
  // Along the lines and across them.
  const [ax, ay] = [Math.sin(angle), Math.cos(angle)]
  const turned = points.map(flat).map(([x, y]): Flat => [x * ax + y * ay, x * ay - y * ax])
  const across = turned.map(([, v]) => v)
  const [low, high] = [Math.min(...across), Math.max(...across)]
  const count = Math.max(1, Math.ceil((high - low) / spacing - 0.01))
  const gap = (high - low) / count
  const rows: Flat[][][] = []
  for (let i = 0; i < count; i++) {
    const v = low + (i + 0.5) * gap
    const cuts: number[] = []
    turned.forEach(([u1, v1], k) => {
      const [u2, v2] = turned[(k + 1) % turned.length]
      if (v1 > v !== v2 > v) cuts.push(u1 + ((v - v1) / (v2 - v1)) * (u2 - u1))
    })
    cuts.sort((a, b) => a - b)
    const row: Flat[][] = []
    for (let k = 0; k + 1 < cuts.length; k += 2)
      if (cuts[k + 1] - cuts[k] > 1)
        row.push([
          [cuts[k], v],
          [cuts[k + 1], v],
        ])
    if (row.length) rows.push(row)
  }
  const place = ([u, v]: Flat) => back([u * ax + v * ay, u * ay - v * ax])
  /** The same rows from either side, first line in either direction. */
  const order = (fromHigh: boolean, reversed: boolean) =>
    (fromHigh ? [...rows].reverse() : rows).flatMap((row, i) =>
      (i % 2 === 1) === reversed ? row : [...row].reverse().map((part) => [part[1], part[0]]),
    )
  const options = [false, true].flatMap((side) => [false, true].map((way) => order(side, way)))
  const from = start && flat(start)
  const reach = (list: Flat[][]) => {
    if (!from || !list.length) return 0
    const [u, v] = list[0][0]
    return Math.hypot(u * ax + v * ay - from[0], u * ay - v * ax - from[1])
  }
  const chosen = options.reduce((a, b) => (reach(b) < reach(a) - 1e-6 ? b : a))
  const lines = chosen.map((part) => part.map(place))
  return { route: lines.flat(), lines, bearing, spacing: gap }
}

export interface FlightOptions {
  /** Metres a second over the survey. */
  speed: number
  /** Metres a second out and home. Default `speed`. */
  transitSpeed?: number
  /** Minutes in the air one battery allows, with whatever is kept in reserve already taken off. */
  battery: number
  /** Minutes on the ground between flights. */
  change?: number
  /** Seconds lost at each turn, slowing, turning and speeding up again. Default 0. */
  turn?: number
  /** Minutes to climb to the survey's height at the start of each flight, and again to come down. Default 0. */
  climb?: number
}

/**
 * The phases of a survey flown on as many batteries as it takes. Each flight leaves the base, goes on where the last
 * one stopped, and turns home in time. Phase ids are `out-1`, `survey-1`, `return-1`, `change-1`, `out-2`…
 * Null when the area is too far for one battery to reach and come home.
 */
export function batteryFlights(
  base: Point,
  route: readonly Point[],
  { speed, transitSpeed = speed, battery, change = 5, turn = 0, climb = 0 }: FlightOptions,
): MissionPhase[] | null {
  if (route.length < 2) throw new RangeError('Expected a route')
  if (!(speed > 0) || !(transitSpeed > 0) || !(battery > 0)) throw new RangeError('Speeds and battery must be over 0')
  if (!(turn >= 0) || !(climb >= 0)) throw new RangeError('Turns and climbs cannot take less than no time')
  const minutes = (metres: number, rate: number) => metres / rate / 60
  /** Minutes lost at a corner of the route: none where it runs straight on. */
  const corner = (i: number) => {
    if (i < 1 || i >= route.length - 1) return 0
    const bend = Math.abs(bearingTo(route[i - 1], route[i]) - bearingTo(route[i], route[i + 1])) % 360
    return Math.min(bend, 360 - bend) > 30 ? turn / 60 : 0
  }
  const flights: { path: CorridorPoint[]; minutes: number }[] = []
  let at: CorridorPoint = [route[0][0], route[0][1]]
  let next = 1
  while (next < route.length) {
    let left = battery - 2 * climb - minutes(metresBetween(base, at), transitSpeed)
    const path = [at]
    let flown = 0
    let turning = 0
    while (next < route.length) {
      const to = route[next]
      const leg = metresBetween(at, to)
      const bend = corner(next)
      if (minutes(leg, speed) + bend + minutes(metresBetween(to, base), transitSpeed) <= left) {
        left -= minutes(leg, speed) + bend
        turning += bend
        flown += leg
        at = [to[0], to[1]]
        path.push(at)
        next += 1
        continue
      }
      // Turn home part of the way along this leg: the furthest point it can still come back from.
      const bearing = bearingTo(at, to)
      let [near, far] = [0, leg]
      for (let i = 0; i < 30; i++) {
        const middle = (near + far) / 2
        const point = pointOnBearing(at, bearing, middle)
        if (minutes(middle, speed) + minutes(metresBetween(point, base), transitSpeed) <= left) near = middle
        else far = middle
      }
      if (near > 1) {
        at = pointOnBearing(at, bearing, near)
        path.push(at)
        flown += near
      }
      break
    }
    // A battery that adds next to nothing would go on for ever.
    if (flown < 20 && next < route.length) return null
    flights.push({ path, minutes: minutes(lineLength(path), speed) + turning })
  }
  const many = flights.length > 1
  return flights.flatMap(({ path, minutes: survey }, i): MissionPhase[] => {
    const [first, last] = [path[0], path[path.length - 1]]
    const n = i + 1
    const phases: MissionPhase[] = [
      {
        id: `out-${n}`,
        label: i ? 'Fly back out' : 'Fly out',
        minutes: minutes(metresBetween(base, first), transitSpeed) + climb,
        path: [base, first],
      },
      { id: `survey-${n}`, label: many ? `Survey, part ${n}` : 'Survey', minutes: survey, path },
      {
        id: `return-${n}`,
        label: 'Return',
        minutes: minutes(metresBetween(last, base), transitSpeed) + climb,
        path: [last, base],
      },
    ]
    if (i < flights.length - 1) phases.push({ id: `change-${n}`, label: 'Change battery', minutes: change })
    return phases
  })
}
