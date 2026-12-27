/** What reading the features of a WFS and of an ArcGIS service have in common. */
import type { Feature, Geometry } from 'geojson'
import { ServiceError } from '../credentials/index.js'
import { axisOrder, swapAxes, type Box, type LayerEpsg } from './boxes.js'
import type { LoadOptions } from './layers.js'

export function withParams(base: string, params: Record<string, string>) {
  const url = new URL(base)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  return url.href
}

export const dimensionOf = ({ type }: Geometry): 0 | 1 | 2 | undefined =>
  /Point$/.test(type) ? 0 : /LineString$/.test(type) ? 1 : /Polygon$/.test(type) ? 2 : undefined

export type Sizes = { epsg: LayerEpsg; cap: number; page: number; options: LoadOptions }
export type Boxed = Sizes & { box: Box; /** Where its features should lie. */ expected: Box; boxEpsg: LayerEpsg }
export type Plan = Sizes & Partial<Boxed>

/**
 * Collects pages up to the cap: checks where they lie, drops repeats, and counts what it is given. Shapes of another
 * dimension than `only` are counted and left out.
 */
export function collector(plan: Plan, key: string | null, host: string, only?: 0 | 1 | 2) {
  const features: Array<Feature<Geometry>> = []
  const seen = new Set<string | number>()
  let order: 'straight' | 'swapped' | undefined
  let withoutShape = 0
  let others = 0
  const rows: Record<string, unknown>[] = []
  return {
    features,
    rows,
    get read() {
      return features.length + withoutShape + others
    },
    get withoutShape() {
      return withoutShape
    },
    /** How many of the page were new. */
    add(page: Array<{ geometry: Geometry | null; properties: Record<string, unknown> }>) {
      const before = features.length + withoutShape + others
      for (const { geometry: sent, properties } of page) {
        // Some servers send the shapes whether or not they are wanted.
        const geometry = plan.options.shapes === false ? null : sent
        const id = key ? (properties[key] as string | number | null | undefined) : undefined
        // The server's own ids change from one request to the next; only the key tells features apart.
        if (id !== undefined && id !== null) {
          if (seen.has(id)) continue
          seen.add(id)
        }
        if (features.length + withoutShape + others >= plan.cap) break
        if (!geometry) {
          withoutShape++
          if (plan.options.rows) rows.push(properties)
          continue
        }
        if (only !== undefined && only !== dimensionOf(geometry)) {
          others++
          continue
        }
        if (!order) {
          const found = plan.expected ? axisOrder(geometry, plan.expected) : 'straight'
          if (found === 'elsewhere')
            throw new ServiceError(
              'service',
              `${host} answered with shapes outside the area asked for, so they were not used.`,
              host,
            )
          // One beside the box says nothing of how the others are written.
          if (found !== 'beside') order = found
        }
        features.push({
          type: 'Feature',
          id: id ?? features.length + 1,
          properties,
          geometry: order === 'swapped' ? swapAxes(geometry) : geometry,
        })
      }
      return features.length + withoutShape + others - before
    },
  }
}
