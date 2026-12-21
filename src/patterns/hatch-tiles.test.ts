import { describe, expect, it } from 'vitest'
import { mercatorUnit, organicHatchRecipe, prepareHatchAreas, renderHatchTile, type LngLatRings } from './index.js'

const square = (w: number, s: number, e: number, n: number) =>
  [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
  ] as [number, number][]

/** The tile (at zoom z) holding a longitude and latitude. */
const tileAt = (lng: number, lat: number, z: number) => {
  const [x, y] = mercatorUnit(lng, lat)
  return [Math.floor(x * 2 ** z), Math.floor(y * 2 ** z)]
}

/** A tile's pixels, a tile with none of the areas being transparent. */
const pixels = (image: { data: Uint8ClampedArray } | null, side: number) =>
  image?.data ?? new Uint8ClampedArray(side * side * 4)

const inked = (image: { data: Uint8ClampedArray }, px: number, py: number, width: number) =>
  image.data[(py * width + px) * 4 + 3] > 0

describe('hatch map tiles', () => {
  for (const style of ['contour', 'patch'] as const) {
    it(`draw the same ${style} field whatever the tile size, so tiles meet without a seam`, () => {
      const recipe = organicHatchRecipe({ style, scale: 0.8 })
      const land: LngLatRings = [square(-130, 45, -110, 60)]
      const areas = prepareHatchAreas({ land })
      const anchor = [-131, 61] as const
      const [x, y] = tileAt(-122, 53, 7)
      const big = renderHatchTile(areas, recipe, anchor, 7, x, y, { tileSize: 512 })!
      const small = renderHatchTile(areas, recipe, anchor, 8, 2 * x + 1, 2 * y, { tileSize: 256 })!
      expect(big.width).toBe(512)
      for (let row = 0; row < 256; row += 7) {
        const a = Array.from(big.data.subarray((row * 512 + 256) * 4, (row * 512 + 512) * 4))
        const b = Array.from(small.data.subarray(row * 256 * 4, (row + 1) * 256 * 4))
        expect(a).toEqual(b)
      }
    })
  }

  it('ink only land inside the chosen coverage, leaving lakes clear', () => {
    // A square of land with a lake, and coverage over its western half (two overlapping parts).
    const land: LngLatRings = [square(-124, 50, -120, 54), square(-122.5, 51.5, -121.5, 52.5)]
    const coverage = [[square(-124, 50, -122, 54)], [square(-123, 51, -121.8, 53)]]
    const areas = prepareHatchAreas({ land, coverage })
    const recipe = organicHatchRecipe({ style: 'patch', opacity: 1 })
    const z = 6
    const [x, y] = tileAt(-122, 52, z)
    const tile = renderHatchTile(areas, recipe, [-125, 55], z, x, y, { tileSize: 512 })!
    const pixel = (lng: number, lat: number) => {
      const [u, v] = mercatorUnit(lng, lat)
      return [Math.floor((u * 2 ** z - x) * 512), Math.floor((v * 2 ** z - y) * 512)]
    }
    const inkNear = (lng: number, lat: number) => {
      const [px, py] = pixel(lng, lat)
      let count = 0
      for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) if (inked(tile, px + dx, py + dy, 512)) count++
      return count
    }
    expect(inkNear(-123.5, 52)).toBeGreaterThan(20) // covered land
    expect(inkNear(-120.5, 52)).toBe(0) // land outside coverage
    expect(inkNear(-122, 52)).toBe(0) // the lake, inside the overlapping coverage
    expect(inkNear(-125.5, 52)).toBe(0) // sea
    // A tile with none of the areas is no tile at all.
    const [fx, fy] = tileAt(-100, 40, z)
    expect(renderHatchTile(areas, recipe, [-125, 55], z, fx, fy)).toBeNull()
  })

  for (const style of ['contour', 'patch'] as const)
    for (const edge of ['cut', 'whole'] as const)
      it(`draw a ${style} tile past its field zoom as that field enlarged, sharp, with ${edge} edges`, () => {
        const recipe = organicHatchRecipe({ style, scale: 0.8 })
        const land: LngLatRings = [square(-130, 45, -110, 60), square(-122.3, 52.9, -121.9, 53.2)]
        const areas = prepareHatchAreas({ land, coverage: [[square(-125, 50, -121.95, 56)]] })
        const anchor = [-131, 61] as const
        const [x, y] = tileAt(-122, 53, 8)
        // The field at zoom 8 on 2 device pixels a CSS pixel is the zoom 9 tiles' field on 1.
        const field = renderHatchTile(areas, recipe, anchor, 8, x, y, { pixelRatio: 2, edge })!
        for (const [i, j] of [
          [0, 0],
          [0, 1],
          [1, 0],
          [1, 1],
        ]) {
          const tile = pixels(
            renderHatchTile(areas, recipe, anchor, 9, 2 * x + i, 2 * y + j, { fieldZoom: 8, edge }),
            512,
          )
          for (let row = 0; row < 512; row += 5) {
            const a = Array.from(
              field.data.subarray(((j * 512 + row) * 1024 + i * 512) * 4, ((j * 512 + row) * 1024 + i * 512 + 512) * 4),
            )
            const b = Array.from(tile.subarray(row * 512 * 4, (row + 1) * 512 * 4))
            expect(b).toEqual(a)
          }
        }
      })

  it('end the coverage on whole strokes, seamless across tiles, and keep the land clip', () => {
    const recipe = organicHatchRecipe({ style: 'patch', opacity: 1 })
    // Land with a lake; coverage stops at -122 longitude.
    const land: LngLatRings = [square(-126, 50, -118, 56), square(-123.4, 52.6, -122.6, 53.4)]
    const coverage = [[square(-127, 49, -122, 57)]]
    const areas = prepareHatchAreas({ land, coverage })
    const anchor = [-127, 57] as const
    const z = 8
    const [x, y] = tileAt(-122, 53, z)
    const cut = renderHatchTile(areas, recipe, anchor, z, x, y, { edge: 'cut' })!
    const whole = renderHatchTile(areas, recipe, anchor, z, x, y, { edge: 'whole' })!
    const column = (lng: number) => Math.floor((mercatorUnit(lng, 53)[0] * 2 ** z - x) * 512)
    const row = (lat: number) => Math.floor((mercatorUnit(-122, lat)[1] * 2 ** z - y) * 512)
    const inkIn = (image: { data: Uint8ClampedArray }, x0: number, x1: number, y0: number, y1: number) => {
      let count = 0
      for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) if (inked(image, px, py, 512)) count++
      return count
    }
    const edge = column(-122)
    const [top, bottom] = [Math.max(0, row(54.5)), Math.min(512, row(51.5))]
    // Cut: nothing past the line. Whole: strokes reach past it, but never far.
    expect(inkIn(cut, edge + 1, edge + 40, top, bottom)).toBe(0)
    expect(inkIn(whole, edge + 1, edge + 12, top, bottom)).toBeGreaterThan(0)
    expect(inkIn(whole, edge + 16, 512, top, bottom)).toBe(0)
    // The lake stays clear.
    const lake = [column(-123.2), column(-122.8), row(53.2), row(52.8)] as const
    expect(inkIn(whole, lake[0], lake[1], lake[2], lake[3])).toBe(0)
    // Seamless: a quarter tile at the next zoom with half the tile size draws the same pixels.
    const small = pixels(
      renderHatchTile(areas, recipe, anchor, z + 1, 2 * x, 2 * y, { tileSize: 256, edge: 'whole' }),
      256,
    )
    for (let r = 0; r < 256; r += 3) {
      const a = Array.from(whole.data.subarray(r * 512 * 4, (r * 512 + 256) * 4))
      const b = Array.from(small.subarray(r * 256 * 4, (r + 1) * 256 * 4))
      expect(b).toEqual(a)
    }
  })
})
