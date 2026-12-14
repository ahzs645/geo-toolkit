import { describe, expect, it } from 'vitest'
import { prefetchUrls, rasterTileZoom, tileBbox3857, tilesCovering, tileUrl } from './tile-prefetch.js'

describe('tilesCovering', () => {
  it('lists the tiles over a view, nearest the middle first', () => {
    const tiles = tilesCovering([-124, 53, -122, 55], 6)
    expect(tiles.length).toBeGreaterThan(0)
    expect(tiles.every((tile) => tile.z === 6)).toBe(true)
    const xs = tiles.map((tile) => tile.x)
    expect(Math.min(...xs)).toBe(Math.floor(((-124 + 180) / 360) * 64))
    expect(Math.max(...xs)).toBe(Math.floor(((-122 + 180) / 360) * 64))
    expect(tilesCovering([-124, 53, -122, 55], 10, 3)).toHaveLength(3)
  })

  it('wraps a view across the antimeridian', () => {
    const xs = tilesCovering([179, -1, -179, 1], 3).map((tile) => tile.x)
    expect(new Set(xs)).toEqual(new Set([7, 0]))
  })

  it('draws a 512 px raster at the rounded map zoom, and a 256 px one a zoom deeper', () => {
    expect(rasterTileZoom(4.6)).toBe(5)
    expect(rasterTileZoom(4.4, 256)).toBe(5)
    expect(rasterTileZoom(12, 512, 0, 8)).toBe(8)
  })
})

describe('tileUrl', () => {
  it('fills XYZ and WMS placeholders as MapLibre does, to the character', () => {
    // The bbox MapLibre 6 asked GeoMet for, read off a request: a prefetch must ask for the same URL.
    expect(tileUrl('https://t/{z}/{x}/{y}.png', { z: 3, x: 1, y: 2 })).toBe('https://t/3/1/2.png')
    expect(tileBbox3857({ z: 0, x: 0, y: 0 })).toBe(
      '-20037508.342789244,-20037508.342789244,20037508.342789244,20037508.342789244',
    )
    expect(tileUrl('w?BBOX={bbox-epsg-3857}', { z: 5, x: 5, y: 10 })).toBe(
      'w?BBOX=-13775786.985667605,6261721.357121639,-12523442.714243278,7514065.628545966',
    )
  })
})

describe('prefetchUrls', () => {
  it('loads a few at a time and counts what loaded', async () => {
    let active = 0
    let most = 0
    const load = async (url: string) => {
      active += 1
      most = Math.max(most, active)
      await new Promise((resolve) => setTimeout(resolve, 2))
      active -= 1
      if (url === 'bad') throw new Error('no')
    }
    expect(await prefetchUrls(['a', 'b', 'bad', 'c', 'd'], { load, concurrency: 2 })).toBe(4)
    expect(most).toBe(2)
  })

  it('stops when aborted', async () => {
    const controller = new AbortController()
    const seen: string[] = []
    const load = async (url: string) => {
      seen.push(url)
      controller.abort()
    }
    await prefetchUrls(['a', 'b', 'c'], { load, concurrency: 1, signal: controller.signal })
    expect(seen).toEqual(['a'])
  })
})
