import { describe, expect, it } from 'vitest'
import { decodeTerrariumElevation } from './terrain.js'
import {
  drawSurfaceTile,
  enlargeSurfaceTile,
  surfaceHeight,
  surfaceTileRgba,
  surfaceTouches,
  surfaceZoom,
  type SurfaceGrid,
} from './surface.js'

/** A plane that rises 10 a degree eastwards and 100 a degree northwards, in cells of a tenth. */
const plane = (west: number, south: number, more: Partial<SurfaceGrid> = {}): SurfaceGrid => {
  const values = new Float32Array(100)
  for (let r = 0; r < 10; r++)
    for (let c = 0; c < 10; c++) values[r * 10 + c] = 10 * (west + (c + 0.5) / 10) + 100 * (south + 1 - (r + 0.5) / 10)
  return {
    values,
    width: 10,
    height: 10,
    left: west,
    top: south + 1,
    cellX: 0.1,
    cellY: 0.1,
    bounds: [west, south, west + 1, south + 1],
    ...more,
  }
}

describe('a surface of height grids', () => {
  it('reads a sloping plane exactly between its cells', () => {
    expect(surfaceHeight([plane(10, 40)], 10.37, 40.62)).toBeCloseTo(103.7 + 4062, 2)
    expect(surfaceHeight([plane(10, 40)], 11.2, 40.5)).toBeNull()
  })
  it('takes the first grid with a height, in metres', () => {
    const feet = plane(10, 40, { metres: 0.3048 })
    ;(feet.values as Float32Array).fill(1000)
    ;(feet.values as Float32Array)[0] = NaN
    expect(surfaceHeight([feet, plane(10, 40)], 10.5, 40.5)).toBeCloseTo(304.8, 3)
    // No data in the first: the one below shows.
    expect(surfaceHeight([feet, plane(10, 40)], 10.05, 40.95)).toBeCloseTo(100.5 + 4095, 2)
  })
  it('draws a tile of the web map with the heights at the pixels’ places', () => {
    const grid = plane(10, 40)
    const tile = { z: 12, x: Math.floor(((10.5 + 180) / 360) * 4096), y: 1545 }
    const heights = new Float32Array(256 * 256).fill(7)
    expect(surfaceTouches(grid, tile)).toBe(true)
    drawSurfaceTile(heights, 256, tile, [grid])
    const lng = ((tile.x + 100.5 / 256) / 4096) * 360 - 180
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + 30.5 / 256)) / 4096))) * 180) / Math.PI
    const own = lat > 40 && lat < 41
    expect(heights[30 * 256 + 100]).toBeCloseTo(own ? 10 * lng + 100 * lat : 7, 1)
    expect(own).toBe(true)
    // Another part of the world keeps what it had.
    const away = new Float32Array(256 * 256).fill(7)
    drawSurfaceTile(away, 256, { z: 12, x: 0, y: 0 }, [grid])
    expect(away.every((v) => v === 7)).toBe(true)
  })
  it('packs heights as Terrarium does, below the sea as well', () => {
    const rgba = surfaceTileRgba(Float32Array.from([1234.5, -86.25, NaN]))
    const read = [0, 4, 8].map((i) => decodeTerrariumElevation(rgba[i], rgba[i + 1], rgba[i + 2]))
    expect(read).toEqual([1234.5, -86.25, 0])
  })
  it('enlarges a tile without steps', () => {
    const from = new Float32Array(256 * 256)
    for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) from[r * 256 + c] = c
    const part = enlargeSurfaceTile(from, { z: 14, x: 3, y: 5 }, { z: 16, x: 13, y: 20 }, 256)
    // The second quarter: pixel columns 64 to 128 of the tile further out.
    expect(part[0]).toBeCloseTo(64 + 0.5 / 4 - 0.5, 4)
    expect(part[255]).toBeCloseTo(64 + 255.5 / 4 - 0.5, 4)
  })
  it('goes as close as its cells are fine', () => {
    expect(surfaceZoom([], 14)).toBe(14)
    expect(surfaceZoom([plane(10, 40)], 0)).toBe(4)
    expect(surfaceZoom([plane(10, 40, { bounds: [10, 40, 10.0001, 41] })], 14)).toBe(17)
  })
})
