import { describe, expect, it } from 'vitest'
import {
  SDF_PATTERN_RADIUS_PX,
  sdfGrainPattern,
  sdfHatchPattern,
  sdfPatternAlpha,
  type SdfPatternImage,
} from './index.js'

/** The share of a tile drawn: alpha at or past the edge (191.25, MapLibre's 0.75); a pixel on it is half drawn. */
const inked = (image: SdfPatternImage) => {
  let count = 0
  for (let i = 3; i < image.data.length; i += 4) count += image.data[i] > 191 ? 1 : image.data[i] === 191 ? 0.5 : 0
  return count / (image.width * image.height)
}
const alpha = (image: SdfPatternImage, x: number, y: number) => image.data[(y * image.width + x) * 4 + 3]

describe('SDF hatch pattern', () => {
  it('draws lines as wide as asked, at any angle, with no colour of its own', () => {
    for (const angleDeg of [0, 30, 45, 90, 120]) {
      const image = sdfHatchPattern({ spacing: 6, width: 1.5, angleDeg, pixelRatio: 2 })
      expect(image.sdf).toBe(true)
      expect(inked(image)).toBeCloseTo(1.5 / 6, 1)
      for (let i = 0; i < image.data.length; i += 4)
        expect(image.data[i] + image.data[i + 1] + image.data[i + 2]).toBe(0)
    }
  })

  it('repeats exactly: a line leaving one edge comes back on the other', () => {
    const image = sdfHatchPattern({ spacing: 5, width: 1, angleDeg: 45, pixelRatio: 2 })
    // On a 45° line the distance across the tile's left and right edges, and top and bottom, runs on.
    for (let y = 0; y < image.height; y++)
      expect(Math.abs(alpha(image, 0, y) - alpha(image, image.width - 1, y))).toBeLessThan(60)
    for (let x = 0; x < image.width; x++)
      expect(Math.abs(alpha(image, x, 0) - alpha(image, x, image.height - 1))).toBeLessThan(60)
  })

  it('reads the edge at 192 and falls to 0 a few pixels out', () => {
    const image = sdfHatchPattern({ spacing: 20, width: 4, angleDeg: 90, pixelRatio: 1 })
    // Vertical lines through x = 0 (and the tile's repeat): the edge is 2 px out.
    const row = Array.from({ length: image.width }, (_, x) => alpha(image, x, 0))
    expect(row[0]).toBeGreaterThan(192)
    expect(row[2 + SDF_PATTERN_RADIUS_PX]).toBe(0)
    expect(Math.max(...row.slice(1, 3))).toBeGreaterThanOrEqual(192)
    expect(Math.min(...row.slice(1, 4))).toBeLessThan(192)
  })

  it('names each drawing by everything that draws it', () => {
    const a = sdfHatchPattern({ spacing: 5, width: 1, angleDeg: 45 })
    expect(sdfHatchPattern({ spacing: 5, width: 1, angleDeg: 45 }).id).toBe(a.id)
    expect(sdfHatchPattern({ spacing: 5, width: 1, angleDeg: 46 }).id).not.toBe(a.id)
    expect(sdfHatchPattern({ spacing: 5, width: 1, angleDeg: 45, pixelRatio: 3 }).id).not.toBe(a.id)
    expect(() => sdfHatchPattern({ spacing: 0, width: 1, angleDeg: 0 })).toThrow(RangeError)
  })
})

describe('SDF grain pattern', () => {
  it('scatters about as many specks as asked, the same for the same seed', () => {
    const grain = sdfGrainPattern({ size: 128, density: 6, minRadius: 0.5, maxRadius: 0.5, pixelRatio: 2 })
    expect(grain.width).toBe(256)
    // 98 specks of radius 1 device pixel over 256² pixels: about π · 98 / 65,536 of the tile.
    expect(inked(grain)).toBeGreaterThan(0.002)
    expect(inked(grain)).toBeLessThan(0.01)
    expect(sdfGrainPattern({ size: 128, density: 6, minRadius: 0.5, maxRadius: 0.5, pixelRatio: 2 }).data).toEqual(
      grain.data,
    )
    expect(sdfGrainPattern({ seed: 2 }).id).not.toBe(sdfGrainPattern({ seed: 1 }).id)
  })

  it('carries a speck at the edge across into the next tile', () => {
    const grain = sdfGrainPattern({ size: 32, density: 40, minRadius: 1, maxRadius: 1.5, seed: 4, pixelRatio: 2 })
    // The field on each edge runs on into the opposite edge: tiled side by side, no column jumps
    // more than its neighbours inside the tile do.
    const step = (x0: number, x1: number) =>
      Math.max(...Array.from({ length: grain.height }, (_, y) => Math.abs(alpha(grain, x0, y) - alpha(grain, x1, y))))
    const inside = Math.max(...Array.from({ length: grain.width - 1 }, (_, x) => step(x, x + 1)))
    expect(step(grain.width - 1, 0)).toBeLessThanOrEqual(inside)
  })

  it('stores 192 on the edge, 255 well inside and 0 past the radius', () => {
    expect(sdfPatternAlpha(0)).toBe(191)
    expect(sdfPatternAlpha(-2)).toBe(255)
    expect(sdfPatternAlpha(SDF_PATTERN_RADIUS_PX * 0.75)).toBe(0)
  })
})
