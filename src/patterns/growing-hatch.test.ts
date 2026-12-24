import { describe, expect, it } from 'vitest'
import {
  GROWING_STROKE_BYTES,
  GROWING_TILE_SIZE,
  growingHatchStrokes,
  growingHatchTile,
  inkRegion,
  inkRegionContains,
  mercatorUnit,
  organicHatchRecipe,
  prepareInkAreas,
  type GrownStroke,
  type LngLatRings,
} from './index.js'

const square = (w: number, s: number, e: number, n: number) =>
  [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
  ] as [number, number][]

const tileAt = (lng: number, lat: number, z: number) => {
  const [x, y] = mercatorUnit(lng, lat)
  return { z, x: Math.floor(x * 2 ** z), y: Math.floor(y * 2 ** z) }
}
const point = ([ax, ay, cx, cy, bx, by]: GrownStroke['points'], t: number): [number, number] => [
  ax * (1 - t) ** 2 + 2 * cx * t * (1 - t) + bx * t * t,
  ay * (1 - t) ** 2 + 2 * cy * t * (1 - t) + by * t * t,
]
const length = ({ points }: GrownStroke) => {
  let total = 0
  for (let i = 1; i <= 8; i++) {
    const [ax, ay] = point(points, (i - 1) / 8)
    const [bx, by] = point(points, i / 8)
    total += Math.hypot(bx - ax, by - ay)
  }
  return total
}
const inland = prepareInkAreas({ land: [square(-135, 45, -110, 62)] })
const children = ({ z, x, y }: { z: number; x: number; y: number }) =>
  [0, 1, 2, 3].map((i) => ({ z: z + 1, x: 2 * x + (i & 1), y: 2 * y + (i >> 1) }))

describe('growing hatch', () => {
  for (const style of ['contour', 'patch', 'ridge'] as const) {
    const recipe = organicHatchRecipe({ style })

    it(`ends a ${style} level as the next one starts, so a zoom never redraws it`, () => {
      const id = tileAt(-123, 53, 8)
      const end = growingHatchStrokes(growingHatchTile(inland, recipe, id)!, 1)
      // Points along the parent's strokes, by 8 pixel cells.
      const cells = new Map<string, [number, number][]>()
      for (const { points } of end)
        for (let i = 0; i <= 20; i++) {
          const at = point(points, i / 20)
          const key = `${at[0] >> 3}/${at[1] >> 3}`
          cells.set(key, [...(cells.get(key) ?? []), at])
        }
      let total = 0
      let worst = 0
      children(id).forEach((child) => {
        const dx = (child.x - 2 * id.x) * GROWING_TILE_SIZE
        const dy = (child.y - 2 * id.y) * GROWING_TILE_SIZE
        for (const stroke of growingHatchStrokes(growingHatchTile(inland, recipe, child)!, 0)) {
          // A tile is drawn at half its own size where its level starts.
          total += length(stroke) / 2
          const [x, y] = point(stroke.points, 0.5).map((v, k) => (v + (k ? dy : dx)) / 2)
          let near = Infinity
          for (const i of [-1, 0, 1])
            for (const j of [-1, 0, 1])
              for (const [a, b] of cells.get(`${(x >> 3) + i}/${(y >> 3) + j}`) ?? [])
                near = Math.min(near, Math.hypot(a - x, b - y))
          worst = Math.max(worst, near)
        }
      })
      expect(worst).toBeLessThan(0.9)
      const whole = end.reduce((sum, stroke) => sum + length(stroke), 0)
      expect(Math.abs(total / whole - 1)).toBeLessThan(0.01)
    })

    it(`keeps one tone while a ${style} level grows`, () => {
      const tile = growingHatchTile(inland, recipe, tileAt(-123, 53, 9))!
      const tones = [0, 0.2, 0.4, 0.6, 0.8, 1].map((growth) => {
        const scale = 0.5 * 2 ** growth
        const ink = growingHatchStrokes(tile, growth).reduce((sum, s) => sum + length(s) * scale * s.width, 0)
        return ink / (GROWING_TILE_SIZE * scale) ** 2
      })
      expect(Math.max(...tones) / Math.min(...tones)).toBeLessThan(1.2)
    })
  }

  it('stands every new ridge stroke from line to line from the start, so the white lines hold at half zooms', () => {
    const tile = growingHatchTile(inland, organicHatchRecipe({ style: 'ridge' }), tileAt(-123, 53, 9))!
    const shorts = new Int16Array(tile.data)
    const bytes = new Uint8Array(tile.data)
    const heights = { old: [] as number[], fresh: [] as number[] }
    for (let i = 0; i < tile.count; i++) {
      const [w0, , comes] = bytes.subarray(i * GROWING_STROKE_BYTES + 24)
      // Growing from the middle, as the other fields' new strokes do, would leave loose dashes.
      expect(comes).not.toBe(255)
      const height = shorts[(i * GROWING_STROKE_BYTES) / 2 + 5] - shorts[(i * GROWING_STROKE_BYTES) / 2 + 1]
      if (comes) expect(w0).toBe(0)
      if (comes || w0) heights[comes ? 'fresh' : 'old'].push(height)
    }
    const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length
    expect(heights.fresh.length).toBeGreaterThan(2000)
    expect(Math.abs(mean(heights.fresh) / mean(heights.old) - 1)).toBeLessThan(0.03)
  })

  it('draws the same tile every time, and none where there is no land', () => {
    const recipe = organicHatchRecipe({})
    const id = tileAt(-123, 53, 10)
    const [a, b] = [growingHatchTile(inland, recipe, id)!, growingHatchTile(inland, recipe, id)!]
    expect(a.data.byteLength).toBe(a.count * GROWING_STROKE_BYTES)
    expect(new Uint8Array(a.data)).toEqual(new Uint8Array(b.data))
    expect(growingHatchTile(inland, recipe, tileAt(-40, 20, 10))).toBeNull()
  })

  it('leaves water dry at both ends of a level, lakes and coverage included', () => {
    const lake = square(-123.3, 52.9, -122.9, 53.1)
    const land: LngLatRings = [square(-123.5, 52, -122, 54), lake]
    const coverage: LngLatRings[] = [[square(-124, 51, -122.7, 55)]]
    const areas = prepareInkAreas({ land, coverage })
    const id = tileAt(-123, 53, 8)
    const region = inkRegion(land)
    const covered = inkRegion(coverage[0])
    const tile = growingHatchTile(areas, organicHatchRecipe({}), id)!
    const world = GROWING_TILE_SIZE * 2 ** id.z
    for (const growth of [0, 1]) {
      const strokes = growingHatchStrokes(tile, growth)
      expect(strokes.length).toBeGreaterThan(50)
      for (const { points } of strokes)
        for (const t of [0, 0.5, 1]) {
          const [x, y] = point(points, t)
          const ux = (id.x * GROWING_TILE_SIZE + x) / world
          const uy = (id.y * GROWING_TILE_SIZE + y) / world
          // The mask is sampled on a grid: a stroke's end may stand a few pixels over the line.
          const close = [-4, 0, 4].some((dx) =>
            [-4, 0, 4].some(
              (dy) =>
                inkRegionContains(region, ux + dx / world, uy + dy / world) &&
                inkRegionContains(covered, ux + dx / world, uy + dy / world),
            ),
          )
          expect(close).toBe(true)
        }
    }
  })

  it('weighs strokes by the shade under them', () => {
    const id = tileAt(-123, 53, 9)
    const mean = (shade: number) => {
      const strokes = growingHatchStrokes(
        growingHatchTile(inland, organicHatchRecipe({}), id, { shade: () => shade })!,
        1,
      )
      return strokes.reduce((sum, s) => sum + s.width, 0) / strokes.length
    }
    expect(mean(0)).toBeLessThan(mean(0.5) * 0.7)
    expect(mean(1)).toBeGreaterThan(mean(0.5) * 1.3)
  })
})
