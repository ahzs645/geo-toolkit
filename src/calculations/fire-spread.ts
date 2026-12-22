/**
 * How far a wildfire could run in the next hours, from the Canadian Forest Fire Behavior Prediction (FBP) System's
 * published equations (Forestry Canada 1992, ST-X-3; Van Wagner 1987, FTR 35).
 *
 * This is a planning estimate of potential spread on level ground: it leaves out slope, buildup, crown fraction,
 * fuel breaks, spotting and suppression. A real front usually moves less, and in runs. Never use it for evacuation or
 * crew safety.
 */

type Point = readonly [lng: number, lat: number]

/** ISI–spread curve constants a, b, c for the fuel types that need no mix or curing (FBP table 6). */
const FUELS = {
  'C-1': [90, 0.0649, 4.5],
  'C-2': [110, 0.0282, 1.5],
  'C-3': [110, 0.0444, 3],
  'C-4': [110, 0.0293, 1.5],
  'C-5': [30, 0.0697, 4],
  'C-7': [45, 0.0305, 2],
  'D-1': [30, 0.0232, 1.6],
  'S-1': [75, 0.0297, 1.3],
  'S-2': [40, 0.0438, 1.7],
  'S-3': [55, 0.0829, 3.2],
} as const satisfies Record<string, readonly [number, number, number]>
export type FireFuel = keyof typeof FUELS

/** Fine fuel moisture (%) at equilibrium with dry air: temperature °C, relative humidity %. */
export function equilibriumMoisture(temperature: number, humidity: number): number {
  return (
    0.942 * humidity ** 0.679 +
    11 * Math.exp((humidity - 100) / 10) +
    0.18 * (21.1 - temperature) * (1 - Math.exp(-0.115 * humidity))
  )
}

/** Initial Spread Index from fine fuel moisture (%) and wind (km/h). */
export function initialSpreadIndex(moisture: number, wind: number): number {
  const fuel = 91.9 * Math.exp(-0.1386 * moisture) * (1 + moisture ** 5.31 / 4.93e7)
  return 0.208 * Math.exp(0.05039 * wind) * fuel
}

/** Head-fire rate of spread, metres per minute. */
export function headFireRate(isi: number, fuel: FireFuel): number {
  const [a, b, c] = FUELS[fuel]
  return a * (1 - Math.exp(-b * isi)) ** c
}

/** Length-to-breadth ratio of the fire ellipse in timber at a wind speed (km/h). */
export function lengthToBreadth(wind: number): number {
  return 1 + 8.729 * (1 - Math.exp(-0.03 * wind)) ** 2.155
}

/** Spread rate at an angle off the heading, in the head rate's units: the fire ellipse seen from its rear focus. */
export function spreadAtAngle(headRate: number, breadthRatio: number, degreesOffHeading: number): number {
  const eccentricity = Math.sqrt(1 - 1 / breadthRatio ** 2)
  return (headRate * (1 - eccentricity)) / (1 - eccentricity * Math.cos((degreesOffHeading * Math.PI) / 180))
}

export interface FireHour {
  /** °C */
  temperature: number
  /** % */
  humidity: number
  /** km/h */
  wind: number
  /** Bearing the wind blows from; the fire heads the other way. */
  windFrom: number
}

/** Metres a fire could advance along `bearing` in one hour of this weather. */
export function hourlyAdvance(hour: FireHour, fuel: FireFuel, bearing: number): number {
  const isi = initialSpreadIndex(equilibriumMoisture(hour.temperature, hour.humidity), hour.wind)
  const off = bearing - (hour.windFrom + 180)
  return spreadAtAngle(headFireRate(isi, fuel) * 60, lengthToBreadth(hour.wind), off)
}

/**
 * Metres of advance after each hour, on evenly spaced bearings: `growth[h][b]` is the reach after `h` hours along
 * `b * 360 / bearings`. The first row is all zero.
 */
export function fireGrowth(hours: readonly FireHour[], fuel: FireFuel, bearings = 36): number[][] {
  const rows = [new Array<number>(bearings).fill(0)]
  for (const hour of hours) {
    const last = rows[rows.length - 1]
    rows.push(last.map((reach, i) => reach + hourlyAdvance(hour, fuel, (i * 360) / bearings)))
  }
  return rows
}

/** Reach along any bearing from one row of `fireGrowth`. */
export function growthAt(row: readonly number[], bearing: number): number {
  const at = ((((bearing % 360) + 360) % 360) / 360) * row.length
  const i = Math.floor(at) % row.length
  return row[i] + (row[(i + 1) % row.length] - row[i]) * (at - Math.floor(at))
}

const METRES = 111_195

/**
 * The outline of a fire known only as points (satellite detections), each grown by one row of `fireGrowth`: the
 * furthest any of them reaches on every bearing from their centre. A closed ring, star-shaped, so it closes over
 * unburned pockets and bays. Detections inside one bearing step of each other smooth to their furthest.
 */
export function fireOutline(points: readonly Point[], growth: readonly number[], steps = 72): [number, number][] {
  if (!points.length) return []
  const lng = points.reduce((sum, point) => sum + point[0], 0) / points.length
  const lat = points.reduce((sum, point) => sum + point[1], 0) / points.length
  const kx = METRES * Math.cos((lat * Math.PI) / 180)
  const local = points.map((point) => [(point[0] - lng) * kx, (point[1] - lat) * METRES] as const)
  const reach = Array.from({ length: steps }, (_, i) => {
    const angle = (i / steps) * 2 * Math.PI
    const [dx, dy] = [Math.sin(angle), Math.cos(angle)]
    let furthest = 0
    for (const [x, y] of local) {
      const along = x * dx + y * dy
      const across = Math.abs(x * dy - y * dx)
      const grown = growthAt(growth, (angle * 180) / Math.PI)
      // A point off the ray still carries the outline along it, less for every metre it sits aside.
      const spare = Math.max(60, along * Math.tan(Math.PI / steps) * 1.6 + grown * 0.35)
      if (across <= spare) furthest = Math.max(furthest, along + grown * (1 - 0.3 * (across / spare)))
    }
    return furthest
  })
  // Rays that met no point take the middle of their neighbours, never a spike back to the centre.
  const filled = reach.map((value, i) => {
    if (value > 0) return value
    let [back, ahead] = [1, 1]
    while (back < steps && !reach[(i - back + steps * 2) % steps]) back++
    while (ahead < steps && !reach[(i + ahead) % steps]) ahead++
    const [a, b] = [reach[(i - back + steps * 2) % steps] || 60, reach[(i + ahead) % steps] || 60]
    return a + ((b - a) * back) / (back + ahead)
  })
  // A bay only a few rays wide is a gap between detections, not unburned ground: close it.
  const around = (values: readonly number[], pick: (...values: number[]) => number) =>
    values.map((_, i) => pick(...[-2, -1, 0, 1, 2].map((step) => values[(i + step + steps) % steps])))
  const closed = around(around(filled, Math.max), Math.min)
  const ring = closed.map((metres, i): [number, number] => {
    const angle = (i / steps) * 2 * Math.PI
    return [lng + (Math.sin(angle) * metres) / kx, lat + (Math.cos(angle) * metres) / METRES]
  })
  return [...ring, ring[0]]
}

export interface FireApproach {
  /** Metres left after each hour, never below 0. */
  remaining: number[]
  /** Where the fire starts from and where on the line it is heading, for the closest approach over the whole run. */
  from: [number, number]
  to: [number, number]
}

/**
 * Distance left between the fire and a line, hour by hour: for every detection and every sample of the line, the gap
 * less the reach on that bearing. Line vertices more than `spacing` metres apart are filled in.
 */
export function fireApproach(
  points: readonly Point[],
  line: readonly Point[],
  growth: readonly (readonly number[])[],
  spacing = 250,
): FireApproach | null {
  if (!points.length || !line.length || !growth.length) return null
  const lat = line[0][1]
  const kx = METRES * Math.cos((lat * Math.PI) / 180)
  const targets: Point[] = [line[0]]
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]]
    const metres = Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * METRES)
    const pieces = Math.max(1, Math.ceil(metres / spacing))
    for (let k = 1; k <= pieces; k++)
      targets.push([a[0] + ((b[0] - a[0]) * k) / pieces, a[1] + ((b[1] - a[1]) * k) / pieces])
  }
  const remaining = growth.map(() => Number.POSITIVE_INFINITY)
  let pair: { from: Point; to: Point; left: number } | null = null
  for (const from of points)
    for (const to of targets) {
      const [x, y] = [(to[0] - from[0]) * kx, (to[1] - from[1]) * METRES]
      const gap = Math.hypot(x, y)
      const bearing = (Math.atan2(x, y) * 180) / Math.PI
      for (let h = 0; h < growth.length; h++) {
        const left = gap - growthAt(growth[h], bearing)
        if (left < remaining[h]) remaining[h] = left
      }
      const left = gap - growthAt(growth[growth.length - 1], bearing)
      if (!pair || left < pair.left) pair = { from, to, left }
    }
  const closest = pair as { from: Point; to: Point }
  return {
    remaining: remaining.map((metres) => Math.max(0, metres)),
    from: [closest.from[0], closest.from[1]],
    to: [closest.to[0], closest.to[1]],
  }
}
