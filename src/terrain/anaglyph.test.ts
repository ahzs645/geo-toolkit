import { describe, expect, it } from 'vitest'
import {
  anaglyphReach,
  anaglyphReferenceElevation,
  anaglyphRgba,
  anaglyphShift,
  type AnaglyphOptions,
} from './anaglyph.js'

const SIZE = 480
const CELL = 0.75

/** A mound like Silbury Hill (30 m high, 160 m across, flat-topped) on a plain, its upper half drawn light. */
function mound(): AnaglyphOptions {
  const elevations = new Float32Array(SIZE * SIZE),
    rgba = new Uint8ClampedArray(SIZE * SIZE * 4)
  for (let r = 0; r < SIZE; r++)
    for (let c = 0; c < SIZE; c++) {
      const d = Math.hypot(c - SIZE / 2, r - SIZE / 2) * CELL
      const i = r * SIZE + c
      elevations[i] = 150 + 30 * Math.min(1, Math.max(0, (80 - d) / 65))
      rgba.set([...(d < 50 ? [225, 225, 225] : [110, 110, 110]), 255], i * 4)
    }
  return { rgba, elevations, width: SIZE, height: SIZE, cellSizeMeters: CELL, referenceElevation: 150 }
}

/** The measurements LiDAR Lens' own test makes of the lens' middle: fringes by side, and the red picture's offset. */
function measure(pix: ArrayLike<number>) {
  const rad = SIZE * 0.42
  const m = { lR: 0, lC: 0, rR: 0, rC: 0, fringe: 0, split: 0, dx: 0, dy: 0 }
  let n = 0
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const d = Math.hypot(x - SIZE / 2, y - SIZE / 2)
      if (d > rad) continue
      const o = (y * SIZE + x) * 4
      const [r, g, b] = [pix[o], pix[o + 1], pix[o + 2]]
      n++
      m.split += Math.abs(r - g) + Math.abs(r - b)
      if (Math.abs(r - g) > 18) m.fringe++
      if (d < rad * 0.28) continue
      const red = r > g + 25 && r > b + 10,
        cyan = g > r + 25 && b > r + 10
      if (x < SIZE / 2) {
        if (red) m.lR++
        else if (cyan) m.lC++
      } else if (red) m.rR++
      else if (cyan) m.rC++
    }
  m.split /= n
  m.fringe /= n
  // How far the red picture sits from the green one, by the best match along the middle row and column.
  const lag = (across: boolean) => {
    const at = (i: number, channel: number) =>
      pix[(across ? (SIZE / 2) * SIZE + i : i * SIZE + SIZE / 2) * 4 + channel] - 170
    let best = -Infinity,
      where = 0
    for (let shift = -48; shift <= 48; shift++) {
      let sum = 0
      for (let i = 60; i < SIZE - 60; i++) sum += at(i, 0) * at(i + shift, 1)
      if (sum > best) {
        best = sum
        where = shift
      }
    }
    return -where
  }
  m.dx = lag(true)
  m.dy = lag(false)
  return m
}

describe('anaglyphShift', () => {
  it('is true height through a 63 mm eye gap at 600 mm, capped smoothly at 28 pixels between the eyes', () => {
    // 1 m at 0.75 m a pixel, 30×: 0.105 × 30 / 0.75 = 4.2 px, halved between the eyes, tanh-capped.
    expect(anaglyphShift(1, 0, { cellSizeMeters: 0.75 })).toBeCloseTo(14 * Math.tanh(4.2 / 28), 9)
    expect(anaglyphShift(10, 0, { cellSizeMeters: 0.75 })).toBeCloseTo(12.672, 3)
    expect(anaglyphShift(-10, 0, { cellSizeMeters: 0.75 })).toBeCloseTo(-12.672, 3)
    expect(anaglyphShift(10, 0, { cellSizeMeters: 0.75, invert: true })).toBeCloseTo(-12.672, 3)
    expect(anaglyphShift(1e6, 0, { cellSizeMeters: 0.75, strength: 4 })).toBeLessThanOrEqual(14)
    expect(anaglyphShift(5, 0, { cellSizeMeters: 0.75, strength: 0 })).toBe(0)
  })
  it('eases off where the ground is so steep the picture would fold', () => {
    // 1 m a pixel is 4.2 px of parallax a pixel, over the 1.5 allowed: the shift is cut by 1.5 / 4.2.
    expect(anaglyphShift(4, 1, { cellSizeMeters: 0.75 })).toBeCloseTo(14 * Math.tanh((4 * 1.5) / 28), 9)
  })
})

describe('anaglyphRgba', () => {
  it('leaves level grey ground grey and sends each eye its own colour', () => {
    const flat = (value: number[]) =>
      anaglyphRgba({
        rgba: Uint8ClampedArray.from({ length: 100 }, (_, i) => value[i % 4]),
        elevations: new Float32Array(25).fill(7),
        width: 5,
        height: 5,
        cellSizeMeters: 1,
        referenceElevation: 7,
      })
    expect([...flat([255, 255, 255, 255]).slice(48, 52)]).toEqual([255, 255, 255, 255])
    expect([...flat([90, 90, 90, 200]).slice(48, 52)]).toEqual([90, 90, 90, 200])
    // Dubois' matrices summed: pure red goes to (0.4126, 0.3384, −0.0874) of full.
    expect([...flat([255, 0, 0, 255]).slice(48, 52)]).toEqual([105, 86, 0, 255])
    // A white line on black, raised: red to its right (left eye), cyan to its left.
    const width = 61
    const rgba = new Uint8ClampedArray(width * 3 * 4)
    for (let i = 0; i < width * 3; i++) rgba.set(i % width === 30 ? [255, 255, 255, 255] : [0, 0, 0, 255], i * 4)
    const line = anaglyphRgba({
      rgba,
      elevations: new Float32Array(width * 3).fill(10),
      width,
      height: 3,
      cellSizeMeters: 0.105 * 30 * 0.5,
      referenceElevation: 7,
      maxParallax: 1e6,
    })
    // 3 m × 2 px a metre: each eye's line moves 3 px.
    const pixel = (x: number) => [...line.slice((width + x) * 4, (width + x) * 4 + 3)]
    expect(pixel(33)).toEqual([255, 0, 0])
    expect(pixel(27)).toEqual([0, 255, 255])
    expect(pixel(30)).toEqual([0, 0, 0])
  })

  it("passes LiDAR Lens' own checks: a mound comes forward, sideways only, and invert swaps it", () => {
    const scene = mound()
    const off = measure(scene.rgba)
    expect(off.split).toBeLessThan(8)
    const medium = measure(anaglyphRgba(scene))
    expect(medium.lC).toBeGreaterThan(medium.lR * 1.15)
    expect(medium.rR).toBeGreaterThan(medium.rC * 1.15)
    expect(Math.abs(medium.dy)).toBeLessThan(3)
    expect(medium.dx).toBeGreaterThan(0)
    expect(medium.fringe).toBeGreaterThan(0.01)
    expect(medium.split).toBeGreaterThan(off.split + 4)
    const inverted = measure(anaglyphRgba({ ...scene, invert: true }))
    expect(inverted.lR).toBeGreaterThan(inverted.lC * 1.15)
    expect(inverted.rC).toBeGreaterThan(inverted.rR * 1.15)
    expect(inverted.dx).toBe(-medium.dx)
    const low = measure(anaglyphRgba({ ...scene, strength: 0.5 }))
    const strong = measure(anaglyphRgba({ ...scene, strength: 4 }))
    expect(strong.lC).toBeGreaterThan(strong.lR * 1.15)
    // Their level for the low setting (a mean split over 8) is for a picture full of edges; this one has a single edge.
    expect(low.split).toBeGreaterThan(off.split + 4)
    expect(strong.split + 1).toBeGreaterThanOrEqual(low.split)
  })

  it('is the same picture whole or in tiles padded by its reach', () => {
    const scene = mound()
    // Texture and gaps, so any pixel read from the wrong place shows.
    const rgba = scene.rgba as Uint8ClampedArray,
      elevations = scene.elevations as Float32Array
    for (let i = 0; i < SIZE * SIZE; i++) {
      rgba[i * 4] = (i * 7919) % 256
      rgba[i * 4 + 1] = (i * 104729) % 256
      if (i % 97 === 0) rgba[i * 4 + 3] = 0
      if (i % 211 === 0) elevations[i] = NaN
    }
    const whole = anaglyphRgba({ ...scene, strength: 4 })
    const reach = anaglyphReach()
    expect(reach).toBe(15)
    const side = 120
    let different = 0
    for (let ty = 1; ty < 3; ty++)
      for (let tx = 1; tx < 3; tx++) {
        const width = side + 2 * reach,
          height = side + 2
        const tile = {
          rgba: new Uint8ClampedArray(width * height * 4),
          elevations: new Float32Array(width * height),
          width,
          height,
        }
        for (let r = 0; r < height; r++) {
          const from = (ty * side - 1 + r) * SIZE + tx * side - reach
          tile.rgba.set(rgba.subarray(from * 4, (from + width) * 4), r * width * 4)
          tile.elevations.set(elevations.subarray(from, from + width), r * width)
        }
        const out = anaglyphRgba({ ...scene, ...tile, strength: 4 })
        for (let r = 0; r < side; r++)
          for (let c = 0; c < side * 4; c++)
            if (out[((r + 1) * width + reach) * 4 + c] !== whole[((ty * side + r) * SIZE + tx * side) * 4 + c])
              different++
      }
    expect(different).toBe(0)
  })

  it('takes the middle elevation of a view as its reference, whatever is missing', () => {
    const elevations = Float32Array.from({ length: 300 * 300 }, (_, i) => (i % 300) / 2)
    expect(anaglyphReferenceElevation(elevations, 300)).toBeCloseTo(75, -1)
    elevations.fill(NaN, 0, 100 * 300)
    expect(anaglyphReferenceElevation(elevations, 300)).toBeCloseTo(75, -1)
    expect(anaglyphReferenceElevation(new Float32Array(400).fill(NaN), 20)).toBeNaN()
  })
})
