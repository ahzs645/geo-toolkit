/** Points from the coordinates in a table's fields, as ArcGIS's XY Table To Point. */
import type { Feature, Point } from 'geojson'
import type { CoordinateSystem } from '../coordinate-systems.js'
import type { JoinRow } from './attribute-join.js'

export type XYOptions = { x: string; y: string; z?: string; system: CoordinateSystem }
export type XYResult = {
  /** One for each row, but those left out, with the row's number (from 1) as its id and all of its fields. */
  features: Feature<Point | null>[]
  /** Rows without coordinates: they stay, without a shape. */
  empty: number[]
  /** Rows left out because their longitude or latitude is beyond 400 degrees. */
  outside: number[]
}
/** The points come in longitude and latitude, whatever system the fields are in. */
export function pointsFromTable(rows: readonly JoinRow[], { x, y, z, system }: XYOptions): XYResult {
  const out: XYResult = { features: [], empty: [], outside: [] }
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
  rows.forEach((row, i) => {
    const id = i + 1
    const [east, north] = [number(row[x]), number(row[y])]
    const height = z ? number(row[z]) : null
    if (system.kind === 'geographic' && (Math.abs(east ?? 0) > 400 || Math.abs(north ?? 0) > 400)) {
      out.outside.push(id)
      return
    }
    let geometry: Point | null = null
    if (east !== null && north !== null) {
      const at = system.toLngLat(east, north)
      if (at.every(Number.isFinite)) geometry = { type: 'Point', coordinates: height === null ? at : [...at, height] }
    }
    if (!geometry) out.empty.push(id)
    out.features.push({ type: 'Feature', id, geometry, properties: { ...row } })
  })
  return out
}
