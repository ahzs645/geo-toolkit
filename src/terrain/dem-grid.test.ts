import { describe, expect, it, vi } from 'vitest'
import {
  groundWindowCell,
  groundWindowLngLat,
  groundWindowZoom,
  loadGroundWindow,
  type DemTileLoad,
} from './dem-grid.js'

const dem = { tiles: ['https://dem/{z}/{x}/{y}'], encoding: 'terrarium' as const, tileSize: 64, maxZoom: 15 }
const center = [-122.75, 53.917] as const

/** Elevation = the pixel's world column, so every cell says where it was cut from. */
const columns: DemTileLoad = async (_dem, tile) =>
  Float32Array.from({ length: 64 * 64 }, (_, i) => tile.x * 64 + (i % 64) - 2 ** (tile.z + 5))

describe('loadGroundWindow', () => {
  it('cuts a square of the DEM own pixels across tile edges', async () => {
    const w = (await loadGroundWindow({ dem, center, radiusMeters: 600, load: columns }))!
    expect(w.demZoom).toBe(15)
    expect(w.width).toBe(w.height)
    expect((w.width * w.cellSizeMeters) / 1200).toBeCloseTo(1, 1)
    for (let c = 1; c < w.width; c++) expect(w.elevations[c] - w.elevations[c - 1]).toBe(1)
    const middle = (w.width - 1) / 2
    expect(Math.abs(w.centerCell[0] - middle)).toBeLessThanOrEqual(0.5)
    const back = groundWindowLngLat(w, ...w.centerCell)
    expect(back[0]).toBeCloseTo(center[0], 9)
    expect(back[1]).toBeCloseTo(center[1], 9)
    const cell = groundWindowCell(w, ...center)
    expect(cell[0]).toBeCloseTo(w.centerCell[0], 6)
    expect(cell[1]).toBeCloseTo(w.centerCell[1], 6)
  })

  it('falls back to the finest zoom that has ground under the centre', async () => {
    const load = vi.fn<DemTileLoad>(async (d, tile) => (tile.z > 13 ? null : columns(d, tile)))
    const w = (await loadGroundWindow({ dem, center, radiusMeters: 600, load }))!
    expect(w.demZoom).toBe(13)
    // One probe for each zoom without ground, never a whole window.
    expect(load.mock.calls.filter(([, tile]) => tile.z > 13)).toHaveLength(2)
  })

  it('is null where no zoom has ground, and leaves missing neighbours NaN', async () => {
    expect(await loadGroundWindow({ dem, center, radiusMeters: 600, load: async () => null })).toBeNull()
    let under: string | null = null
    const w = (await loadGroundWindow({
      dem,
      center,
      radiusMeters: 600,
      load: async (d, tile) => {
        under ??= `${tile.x}/${tile.y}`
        return `${tile.x}/${tile.y}` === under ? columns(d, tile) : null
      },
    }))!
    const missing = w.elevations.filter(Number.isNaN).length
    expect(missing).toBeGreaterThan(0)
    expect(missing).toBeLessThan(w.elevations.length)
  })

  it('reads a coarser zoom for a wide window', () => {
    expect(groundWindowZoom(dem, 53.9, 100)).toBe(15)
    const wide = groundWindowZoom(dem, 53.9, 50_000)
    expect(wide).toBeLessThan(15)
    expect((2 * 50_000) / ((40075016.686 * Math.cos((53.9 * Math.PI) / 180)) / (64 * 2 ** wide))).toBeLessThanOrEqual(
      1024,
    )
  })
})
