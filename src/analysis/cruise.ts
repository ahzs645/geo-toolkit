/**
 * Where to put timber cruise plots: on a grid over timber types, or evenly along a line. Coordinates are
 * planar metres. These lay plots out; whether a layout meets a cruise standard is for the cruiser to check.
 */
import type { Feature, Geometry, LineString, MultiLineString, Point, Position } from 'geojson'
import { bufferLines } from '../editing/geometry.js'

export type Plot = Feature<Point, Record<string, string | number | null>>

export interface CruiseGridOptions {
  /** The attribute that names a feature's timber type; without one each feature is its own type. */
  typeField?: string
  /** Metres between plots, across and up the grid. */
  spacing: [number, number]
  /** Degrees clockwise from the coordinates' north to the grid's. See `trueNorthAt` in `bc-albers`. */
  north?: number
  /** A plot up to this many metres outside its type still counts for it, unless it is in another type. */
  edge?: number
  /** Plots a type of this many hectares needs; two over one hectare and one otherwise by default. */
  least?: (hectares: number) => number
  /** Metres taken off both spacings when a type has too few plots, and the spacing it stops at. */
  step?: number
  closest?: number
}
export interface CruiseGrid {
  /** Numbered from the grid's south to its north, and west to east in each row. */
  plots: Plot[]
  /** The grid's south-west corner, where a plot falls if it is in a type. */
  origin: [number, number]
  types: Array<{
    type: string
    hectares: number
    plots: number
    spacing: [number, number]
    /** Too few plots even at the closest spacing: a small or narrow type to place by hand. */
    short: boolean
  }>
}

const MOST_POINTS = 250_000
type Area = { rings: Position[][]; box: [number, number, number, number] }

function areasOf(geometry: Geometry | null): Area[] {
  if (geometry?.type !== 'Polygon' && geometry?.type !== 'MultiPolygon') return []
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
  return polygons
    .filter((rings) => rings.length)
    .map((rings) => {
      const box: Area['box'] = [Infinity, Infinity, -Infinity, -Infinity]
      for (const [x, y] of rings[0]) {
        box[0] = Math.min(box[0], x)
        box[1] = Math.min(box[1], y)
        box[2] = Math.max(box[2], x)
        box[3] = Math.max(box[3], y)
      }
      return { rings, box }
    })
}
function hectaresOf({ rings }: Area): number {
  let total = 0
  rings.forEach((ring, r) => {
    const [ox, oy] = ring[0]
    let twice = 0
    for (let i = 1; i < ring.length; i++)
      twice += (ring[i - 1][0] - ox) * (ring[i][1] - oy) - (ring[i][0] - ox) * (ring[i - 1][1] - oy)
    total += (Math.abs(twice) / 2) * (r ? -1 : 1)
  })
  return total / 10_000
}
/** How far a point is from an area: 0 in it or on its edge. Anything past `far` is given as Infinity. */
function distanceTo({ rings, box }: Area, x: number, y: number, far: number): number {
  if (x < box[0] - far || y < box[1] - far || x > box[2] + far || y > box[3] + far) return Infinity
  let inside = false
  let nearest = Infinity
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1]
      const [bx, by] = ring[i]
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
      const run = (bx - ax) ** 2 + (by - ay) ** 2
      const t = run && Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / run))
      nearest = Math.min(nearest, Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y))
    }
  if (inside) return 0
  return nearest <= far ? nearest : Infinity
}
const round = (value: number) => Math.round(value * 1000) / 1000

/**
 * A plot grid over timber types. Every type uses the same grid corner; a type that gets too few plots has its
 * own spacing brought in a step at a time until it has enough. A type's area is that of all its polygons.
 */
export function cruiseGrid(features: readonly Feature<Geometry | null>[], options: CruiseGridOptions): CruiseGrid {
  const { typeField, spacing, north = 0, edge = 5, step = 10, closest = 10 } = options
  const least = options.least ?? ((hectares: number) => (hectares > 1 ? 2 : 1))
  if (!spacing.every((s) => Number.isFinite(s) && s >= closest) || !(closest > 0) || !(step > 0))
    throw Error(`Enter plot spacings of ${closest} m or more.`)
  if (!(edge >= 0)) throw Error('Enter an edge distance of 0 m or more.')
  const types = new Map<string, Area[]>()
  features.forEach((feature, i) => {
    const areas = areasOf(feature.geometry)
    if (!areas.length) return
    const type = typeField ? String(feature.properties?.[typeField] ?? '') : String(feature.id ?? i + 1)
    types.set(type, [...(types.get(type) ?? []), ...areas])
  })
  if (!types.size) throw Error('Choose a layer with polygons for the timber types.')

  // The grid is upright in its own axes: `across` runs to the grid's east and `up` to its north.
  const turn = (north * Math.PI) / 180
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)]
  const toGrid = (x: number, y: number) => [x * cos - y * sin, x * sin + y * cos]
  const toMap = (across: number, up: number): [number, number] => [across * cos + up * sin, up * cos - across * sin]
  const limits = (areas: Area[]) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity]
    for (const area of areas)
      for (const [x, y] of area.rings[0]) {
        const [across, up] = toGrid(x, y)
        box[0] = Math.min(box[0], across)
        box[1] = Math.min(box[1], up)
        box[2] = Math.max(box[2], across)
        box[3] = Math.max(box[3], up)
      }
    return box
  }
  const all = [...types.values()].flat()
  const [west, south] = limits(all)
  const result: CruiseGrid = { plots: [], origin: toMap(west, south).map(round) as [number, number], types: [] }
  const found: Array<{ across: number; up: number; plot: Plot }> = []
  for (const [type, areas] of types) {
    const hectares = areas.reduce((sum, area) => sum + hectaresOf(area), 0)
    const others = [...types].filter(([other]) => other !== type).flatMap(([, areas]) => areas)
    const box = limits(areas)
    const place = ([width, height]: [number, number]) => {
      const cells = [
        Math.max(0, Math.ceil((box[0] - edge - west) / width)), Math.max(0, Math.ceil((box[1] - edge - south) / height)),
        Math.floor((box[2] + edge - west) / width), Math.floor((box[3] + edge - south) / height),
      ] // prettier-ignore
      if ((cells[2] - cells[0] + 1) * (cells[3] - cells[1] + 1) > MOST_POINTS)
        throw Error('That spacing is too close for an area this large.')
      const plots: typeof found = []
      for (let row = cells[1]; row <= cells[3]; row++)
        for (let column = cells[0]; column <= cells[2]; column++) {
          const [across, up] = [west + column * width, south + row * height]
          const [x, y] = toMap(across, up)
          const away = Math.min(...areas.map((area) => distanceTo(area, x, y, edge)))
          if (away === Infinity || others.some((area) => distanceTo(area, x, y, 0) === 0)) continue
          const at = [round(x), round(y)]
          const properties = { PLOT_ID: 0, TYPE: type, SPACING: `${width} x ${height}`, OUTSIDE_M: round(away), POINT_X: at[0], POINT_Y: at[1] } // prettier-ignore
          plots.push({ across, up, plot: { type: 'Feature', properties, geometry: { type: 'Point', coordinates: at } } }) // prettier-ignore
        }
      return plots
    }
    const wanted = least(hectares)
    let used = spacing
    let plots = place(used)
    while (plots.length < wanted) {
      const next: [number, number] = [used[0] - step, used[1] - step]
      if (Math.min(...next) < closest) break
      used = next
      plots = place(used)
    }
    for (const plot of plots) found.push(plot)
    result.types.push({ type, hectares, plots: plots.length, spacing: used, short: plots.length < wanted })
  }
  // Rows level to a millimetre are one row, whatever rounding did to them.
  found.sort((a, b) => round(a.up) - round(b.up) || a.across - b.across)
  result.plots = found.map(({ plot }, i) => ({ ...plot, id: i + 1, properties: { ...plot.properties, PLOT_ID: i + 1 } })) // prettier-ignore
  return result
}

export interface CruiseLineOptions {
  /** Metres to each side of the line that the plots stand for. */
  distance: number
  /** Plots for each hectare of that strip. */
  perHectare?: number
}
export interface CruiseLine {
  plots: Plot[]
  lines: Array<{ line: string; length: number; hectares: number; plots: number; spacing: number }>
}

/**
 * Plots along each line: enough for the area within `distance` of it, the first half a spacing from its start
 * and the last at its end, or one alone in the middle. A line in several parts is walked part after part.
 */
export function cruiseLine(features: readonly Feature<Geometry | null>[], options: CruiseLineOptions): CruiseLine {
  const { distance, perHectare = 2 } = options
  if (!(distance > 0) || !(perHectare > 0)) throw Error('Enter a buffer distance and a number of plots above 0.')
  const result: CruiseLine = { plots: [], lines: [] }
  features.forEach((feature, i) => {
    const geometry = feature.geometry as LineString | MultiLineString | null
    if (geometry?.type !== 'LineString' && geometry?.type !== 'MultiLineString') return
    const parts = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates
    const steps: Array<{ from: Position; to: Position; start: number; run: number }> = []
    let length = 0
    for (const part of parts)
      for (let k = 1; k < part.length; k++) {
        const run = Math.hypot(part[k][0] - part[k - 1][0], part[k][1] - part[k - 1][1])
        if (run) steps.push({ from: part[k - 1], to: part[k], start: length, run })
        length += run
      }
    if (!length) return
    const flat = parts.map((part) => part.map(([x, y]) => [x, y] as [number, number]))
    const hectares = areasOf(bufferLines(flat.map((coordinates) => ({ type: 'LineString', coordinates })), distance)).reduce((sum, area) => sum + hectaresOf(area), 0) // prettier-ignore
    const count = Math.ceil(hectares * perHectare)
    if (result.plots.length + count > MOST_POINTS) throw Error('That is too many plots.')
    const spacing = count > 1 ? length / (count - 0.5) : length
    const line = String(feature.id ?? i + 1)
    for (let n = 0, at = 0; n < count; n++) {
      const along = Math.min(length, spacing / 2 + n * spacing)
      while (at < steps.length - 1 && along > steps[at].start + steps[at].run) at++
      const { from, to, start, run } = steps[at]
      const t = Math.min(1, (along - start) / run)
      const [x, y] = [round(from[0] + (to[0] - from[0]) * t), round(from[1] + (to[1] - from[1]) * t)]
      const id = result.plots.length + 1
      result.plots.push({
        type: 'Feature',
        id,
        properties: { PLOT_ID: n + 1, LINE: line, DISTANCE: round(along), POINT_X: x, POINT_Y: y },
        geometry: { type: 'Point', coordinates: [x, y] },
      })
    }
    result.lines.push({ line, length, hectares, plots: count, spacing })
  })
  if (!result.lines.length) throw Error('Choose a layer with lines.')
  return result
}
