import { describe, expect, it } from 'vitest'
import { groundWindowCell, type GroundWindow } from './dem-grid.js'
import { elevationStepMeters, measureLandform, type LandformResult } from './landform.js'
import { lngLatToMercator, mercatorToLngLat } from './terrain.js'

const RAD = Math.PI / 180
const CELL = 1.4

/** Ground drawn from a formula of metres east and north of the window's centre. */
function ground(height: (east: number, north: number) => number, size = 401, cell = CELL): GroundWindow {
  const elevations = new Float32Array(size * size)
  const middle = (size - 1) / 2
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) elevations[r * size + c] = height((c - middle) * cell, (middle - r) * cell)
  const center = [-122.75, 53.917] as const
  const [x, y] = lngLatToMercator(...center)
  const half = (size * cell) / 2 / (40075016.686 * Math.cos(center[1] * RAD))
  const [west, north] = mercatorToLngLat(x - half, y - half),
    [east, south] = mercatorToLngLat(x + half, y + half)
  return {
    width: size,
    height: size,
    elevations,
    cellSizeMeters: cell,
    center,
    bounds: [west, south, east, north],
    centerCell: [middle, middle],
    demZoom: 15,
  }
}

const rounded = (w: GroundWindow, step: number): GroundWindow => ({
  ...w,
  elevations: w.elevations.map((z) => Math.round(z / step) * step),
})
/** Ground falling `degrees` towards a bearing. */
const slope = (degrees: number, towards: number) => (e: number, n: number) =>
  600 - Math.tan(degrees * RAD) * (e * Math.sin(towards * RAD) + n * Math.cos(towards * RAD))
const at = (east: number, north: number, size = 401) => ({
  cell: [(size - 1) / 2 + east / CELL, (size - 1) / 2 - north / CELL] as const,
})
function feature(result: LandformResult) {
  if (result.status !== 'feature') throw new Error(`expected a feature, got ${result.status}`)
  return result.feature
}
/** Within a share of the expected value. */
const near = (value: number, expected: number, share: number) =>
  expect(Math.abs(value - expected) / expected, `${value} against ${expected}`).toBeLessThan(share)

describe('measureLandform on shapes with known sizes', () => {
  const cone = (e: number, n: number) => Math.max(0, 6 * (1 - Math.hypot(e, n) / 25))

  it('measures a cone on level ground', () => {
    const result = measureLandform(ground((e, n) => 600 + cone(e, n)))
    const f = feature(result)
    expect(f.form).toBe('raised')
    near(f.heightMeters, 6, 0.05)
    // The outline is where a tenth of the height is left: nine tenths of the base.
    near(f.equivalentDiameterMeters, 45, 0.05)
    near(f.lengthMeters, 45, 0.07)
    near(f.areaSquareMeters, Math.PI * 22.5 ** 2, 0.1)
    expect(f.roundness).toBeGreaterThan(0.9)
    expect(f.orientationDegrees).toBeNull()
    // Its sides fall 6 m in 25.
    expect(f.edgeSlopeDegrees).toBeCloseTo(Math.atan(6 / 25) / RAD, 0)
    expect([f.surround, f.step, f.cutBy]).toEqual([null, null, null])
    expect(f.openShare).toBe(0)
    if (result.status === 'feature') {
      expect(result.ground.elevationMeters).toBe(606)
      expect(result.ground.slopeDegrees).toBeLessThan(0.1)
      expect(result.ground.aspectDegrees).toBeNull()
    }
  })

  it('gives the same answer wherever on the feature the point is, and its middle', () => {
    const w = rounded(
      ground((e, n) => 600 + cone(e - 6, n - 4)),
      1 / 16,
    )
    const [col, row] = at(6, 4).cell
    for (const [e, n] of [
      [6, 4],
      [20, 4],
      [-8, 4],
      [6, -10],
      [16, 14],
    ]) {
      const f = feature(measureLandform(w, at(e, n)))
      near(f.heightMeters, 6, 0.06)
      near(f.equivalentDiameterMeters, 45, 0.05)
      const [c, r] = groundWindowCell(w, ...f.center)
      expect(Math.hypot(c - col, r - row)).toBeLessThan(1)
    }
  })

  it('takes the ground’s own slope off, and reports it', () => {
    const tilted = slope(8, 120)
    const result = measureLandform(ground((e, n) => tilted(e, n) + cone(e, n)))
    const f = feature(result)
    near(f.heightMeters, 6, 0.05)
    near(f.equivalentDiameterMeters, 45, 0.05)
    expect(f.step).toBeNull()
    if (result.status === 'feature') {
      expect(result.ground.slopeDegrees).toBeCloseTo(8, 1)
      expect(result.ground.aspectDegrees).toBeCloseTo(120, 0)
    }
  })

  it('measures a hollow as deep as a mound is high', () => {
    const f = feature(measureLandform(ground((e, n) => 600 - cone(e, n))))
    expect(f.form).toBe('sunken')
    near(f.heightMeters, 6, 0.05)
    near(f.equivalentDiameterMeters, 45, 0.05)
    expect(f.extremeElevationMeters).toBe(594)
  })

  it.each([30, 90, 145, 178])('finds the length, width and bearing of a long mound lying at %i°', (bearing) => {
    // A flat-topped oval 60 m by 20 m with sides 4 m wide.
    const f = feature(
      measureLandform(
        ground((e, n) => {
          const along = e * Math.sin(bearing * RAD) + n * Math.cos(bearing * RAD),
            across = e * Math.cos(bearing * RAD) - n * Math.sin(bearing * RAD)
          const out = Math.hypot(along / 30, across / 10)
          return 600 + 3 * Math.max(0, Math.min(1, (1 - out) / 0.4))
        }),
      ),
    )
    const off = Math.abs(f.orientationDegrees! - bearing)
    expect(Math.min(off, 180 - off)).toBeLessThan(2)
    near(f.lengthMeters, 0.96 * 60, 0.06)
    near(f.widthMeters, 0.96 * 20, 0.12)
    near(f.heightMeters, 3, 0.05)
    // An ellipse three times as long as wide fills a third of the circle round it.
    near(f.roundness, 1 / 3, 0.15)
  })

  it('tells a large flat-topped mound from its own edge', () => {
    const f = feature(
      measureLandform(
        ground((e, n) => 150 + 30 * Math.max(0, Math.min(1, (80 - Math.hypot(e, n)) / 60)), 513),
        at(50, 0, 513),
      ),
    )
    near(f.heightMeters, 30, 0.03)
    near(f.equivalentDiameterMeters, 148, 0.03)
    expect(f.edgeSlopeDegrees).toBeCloseTo(Math.atan(30 / 60) / RAD, 0)
  })

  it('finds a bank round a pit, and measures the pit from the ground beyond the bank', () => {
    const w = ground((e, n) => {
      const r = Math.hypot(e, n)
      const pit = -4 * Math.max(0, 1 - (r / 12) ** 2),
        bank = 1.2 * Math.exp(-(((r - 16) / 2.5) ** 2))
      return 600 + pit + bank
    })
    const f = feature(measureLandform(w))
    expect(f.form).toBe('sunken')
    near(f.heightMeters, 4, 0.05)
    expect(f.surround?.kind).toBe('bank')
    near(f.surround!.heightMeters, 1.2, 0.15)
    expect(f.surround!.shareOfSides).toBe(1)
  })

  it('finds a ditch round a mound', () => {
    const w = ground((e, n) => {
      const r = Math.hypot(e, n)
      return 600 + 2.5 * Math.max(0, 1 - (r / 14) ** 2) - 0.8 * Math.exp(-(((r - 18) / 2.5) ** 2))
    })
    const f = feature(measureLandform(w))
    expect(f.form).toBe('raised')
    near(f.heightMeters, 2.5, 0.06)
    expect(f.surround?.kind).toBe('ditch')
    near(f.surround!.heightMeters, 0.8, 0.15)
  })

  it('says a terrace edge is a step, how high, and which side is up', () => {
    const terrace = (e: number, n: number) => slope(2, 180)(e, n) + 3 * Math.max(0, Math.min(1, n / 6))
    const f = feature(measureLandform(ground(terrace), at(0, 6)))
    expect(f.step).not.toBeNull()
    near(f.step!.heightMeters, 3, 0.1)
    const off = Math.abs(((f.step!.higherSideDegrees + 180) % 360) - 180)
    expect(off).toBeLessThan(5)
  })

  it('keeps a small mound apart from the hill it stands on', () => {
    const hill = (e: number, n: number) => 30 * Math.exp(-(e * e + n * n) / (2 * 110 ** 2))
    const w = ground((e, n) => 600 + hill(e, n) + 1.5 * Math.max(0, 1 - (Math.hypot(e, n) / 10) ** 2), 513)
    const f = feature(measureLandform(w))
    // The hill's own curve across the mound's width adds to it: 0.3 m in 12 m from its middle.
    near(f.heightMeters, 1.5, 0.25)
    expect(f.equivalentDiameterMeters).toBeLessThan(26)
  })
})

describe('measureLandform and what the data can show', () => {
  it('finds nothing on flat or evenly sloping ground, rounded or not', () => {
    for (const step of [0, 1 / 16, 1 / 8]) {
      for (const degrees of [0, 3, 20]) {
        const plain = ground(slope(degrees, 200))
        const result = measureLandform(step ? rounded(plain, step) : plain)
        expect(result.status).toBe('none')
        if (result.status === 'none') {
          expect(result.ground.slopeDegrees).toBeCloseTo(degrees, 1)
          expect(result.picture.outline).toEqual([])
        }
      }
    }
  })

  it('does not report relief under two of the source’s own steps', () => {
    const bump = (e: number, n: number) => slope(1, 90)(e, n) + 0.2 * Math.max(0, 1 - (Math.hypot(e, n) / 12) ** 2)
    expect(measureLandform(rounded(ground(bump), 1 / 256)).status).toBe('feature')
    const coarse = measureLandform(rounded(ground(bump), 1 / 8))
    expect(coarse.status).toBe('none')
    if (coarse.status === 'none') {
      expect(coarse.ground.verticalStepMeters).toBe(1 / 8)
      expect(coarse.ground.minimumReliefMeters).toBeGreaterThanOrEqual(1 / 4)
    }
  })

  it('says when a feature runs out of the window', () => {
    // An embankment right across it.
    const f = feature(measureLandform(ground((e) => 600 + 3 * Math.max(0, 1 - Math.abs(e) / 10))))
    expect(f.cutBy).toBe('window')
    near(f.heightMeters, 3, 0.07)
    near(f.lengthMeters, 401 * CELL, 0.01)
    near(f.widthMeters, 18, 0.15)
    expect(Math.min(f.orientationDegrees!, 180 - f.orientationDegrees!)).toBeLessThan(1)
    // A mound with its middle near the edge.
    const mound = (e: number, n: number) => 600 + 5 * Math.max(0, 1 - Math.hypot(e - 270, n) / 30)
    expect(feature(measureLandform(ground(mound), at(265, 0))).cutBy).toBe('window')
  })

  it('works round missing cells, and says when they cut a feature', () => {
    const cone = (e: number, n: number) => 600 + 6 * Math.max(0, 1 - Math.hypot(e, n) / 25)
    const speckled = ground(cone)
    for (let i = 7; i < speckled.elevations.length; i += 97) speckled.elevations[i] = NaN
    const middle = speckled.width * 200 + 200
    speckled.elevations[middle] = 606
    const f = feature(measureLandform(speckled))
    near(f.heightMeters, 6, 0.05)
    near(f.equivalentDiameterMeters, 45, 0.06)
    expect(f.cutBy).toBeNull()

    const halved = ground((e, n) => (e > 8 ? NaN : cone(e, n)))
    expect(feature(measureLandform(halved, at(0, 0))).cutBy).toBe('missing-ground')
  })

  it('has no answer off the window or in a gap', () => {
    const w = ground((e) => (e > 50 ? NaN : 600))
    expect(measureLandform(w, at(60, 0)).status).toBe('no-data')
    expect(measureLandform(w, { cell: [-3, 10] }).status).toBe('no-data')
    expect(measureLandform(w, { lngLat: [0, 0] }).status).toBe('no-data')
    expect(measureLandform(w).status).toBe('none')
  })

  it('draws an outline and a picture that agree with the figures', () => {
    const w = ground((e, n) => 600 + 6 * Math.max(0, 1 - Math.hypot(e, n) / 25))
    const result = measureLandform(w, { lngLat: w.center })
    if (result.status !== 'feature') throw new Error('no feature')
    const { outline, areaSquareMeters } = result.feature
    expect(outline[0]).toEqual(outline.at(-1))
    const cells = outline.map(([lng, lat]) => groundWindowCell(w, lng, lat))
    let twice = 0
    for (let i = 1; i < cells.length; i++) twice += cells[i - 1][0] * cells[i][1] - cells[i][0] * cells[i - 1][1]
    near((Math.abs(twice) / 2) * CELL * CELL, areaSquareMeters, 0.03)

    const { picture } = result
    let inside = 0
    for (const m of picture.mask) inside += m
    expect(inside * CELL * CELL).toBeCloseTo(areaSquareMeters, 6)
    expect(picture.relief).toHaveLength(picture.width * picture.height)
    const [c, r] = picture.point
    near(picture.relief[r * picture.width + c], 6, 0.05)
    expect(picture.outline.every(([x, y]) => x > 0 && y > 0 && x < picture.width && y < picture.height)).toBe(true)
  })
})

describe('elevationStepMeters', () => {
  it('reads the step from the heights', () => {
    const wavy = ground((e, n) => 600 + e * 0.071 + Math.sin(n), 101)
    for (const step of [1 / 2, 1 / 8, 1 / 16, 1 / 32, 1 / 256])
      expect(elevationStepMeters(rounded(wavy, step).elevations)).toBe(step)
    expect(elevationStepMeters(rounded(wavy, 0.1).elevations)).toBe(0.1)
    expect(elevationStepMeters(wavy.elevations)).toBe(0)
    expect(elevationStepMeters(new Float32Array(50).fill(12))).toBe(0)
  })
})
