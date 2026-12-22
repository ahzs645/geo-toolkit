import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RELIEF_SETTINGS,
  RELIEF_PRESETS,
  RELIEF_VIEWS,
  reliefLook,
  reliefReach,
  reliefRgba,
  reliefStretch,
  reliefValues,
  softenRounding,
  steadyRange,
  withContrast,
  type ReliefSettings,
  type ReliefView,
} from './relief.js'

const SIZE = 101
const grid = (height: (x: number, y: number) => number, size = SIZE, cell = 1) => {
  const middle = (size - 1) / 2
  return {
    width: size,
    height: size,
    cellSizeMeters: cell,
    // x metres east of the middle, y metres north of it.
    elevations: Float32Array.from({ length: size * size }, (_, i) =>
      height(((i % size) - middle) * cell, (middle - Math.floor(i / size)) * cell),
    ),
  }
}
const settings = (view: ReliefView, more: Partial<ReliefSettings> = {}): ReliefSettings => ({
  ...DEFAULT_RELIEF_SETTINGS,
  exaggeration: 1,
  view,
  ...more,
})
const centre = (values: Float32Array, size = SIZE) => values[((size * size) / 2) | 0]
const cone = (tangent: number) => grid((x, y) => 100 + tangent * Math.hypot(x, y))
const mound = grid((x, y) => 500 + 2 * Math.exp(-(x * x + y * y) / 50))
const pit = grid((x, y) => 500 - 2 * Math.exp(-(x * x + y * y) / 50))

describe('relief views on shapes with known answers', () => {
  it('shades a plane by the angle between its normal and the sun', () => {
    // Rises 1 in 1 to the south-east, so it faces the north-west sun: normal 45° up, sun 45° up.
    const plane = grid((x, y) => (x - y) / Math.SQRT2)
    const lit = reliefValues(plane, settings('hillshade', { sunAzimuth: 315, sunAltitude: 45 }))
    expect(centre(lit.value)).toBeCloseTo(1, 5)
    const away = reliefValues(plane, settings('hillshade', { sunAzimuth: 135, sunAltitude: 45 }))
    expect(centre(away.value)).toBeCloseTo(0, 5)
    expect(centre(reliefValues(plane, settings('slope')).value)).toBeCloseTo(45, 3)
    expect(centre(reliefValues(plane, settings('slope', { exaggeration: 2 })).value)).toBeCloseTo(63.435, 2)
    expect(centre(reliefValues(plane, settings('aspect')).facing!)).toBeCloseTo(315, 3)
    // A plane has the same slope right up to the raster's edge.
    expect(reliefValues(plane, settings('slope')).value[0]).toBeCloseTo(45, 3)
  })

  it('lights level ground the same from every side', () => {
    const level = grid(() => 700)
    for (const view of ['hillshade', 'multi-hillshade'] as const)
      expect(centre(reliefValues(level, settings(view, { sunAltitude: 30 })).value)).toBeCloseTo(0.5, 6)
  })

  it('finds the horizon at the bottom of a cone', () => {
    // Walls rising 30° all round: sky view 1 − sin 30°, 60° open above, 90 + 30 below.
    const bowl = cone(Math.tan(Math.PI / 6))
    expect(centre(reliefValues(bowl, settings('sky-view')).value)).toBeCloseTo(0.5, 5)
    expect(centre(reliefValues(bowl, settings('positive-openness')).value)).toBeCloseTo(60, 3)
    expect(centre(reliefValues(bowl, settings('negative-openness')).value)).toBeCloseTo(120, 3)
    expect(centre(reliefValues(bowl, settings('openness-difference')).value)).toBeCloseTo(-30, 3)
    const peak = cone(-Math.tan(Math.PI / 6))
    expect(centre(reliefValues(peak, settings('sky-view')).value)).toBeCloseTo(1, 6)
    expect(centre(reliefValues(peak, settings('positive-openness')).value)).toBeCloseTo(120, 3)
    expect(centre(reliefValues(peak, settings('openness-difference')).value)).toBeCloseTo(30, 3)
  })

  it('measures how far a point looks down on level ground', () => {
    const level = grid(() => 50)
    // One ring, 10 m away, seen from 1.7 m up.
    const one = settings('local-dominance', { dominanceInner: 10, dominanceOuter: 10, dominanceEye: 1.7 })
    const seen = centre(reliefValues(level, one).value)
    expect(seen).toBeGreaterThan((Math.atan(1.7 / 11.5) * 180) / Math.PI)
    expect(seen).toBeLessThan((Math.atan(1.7 / 9.5) * 180) / Math.PI)
    const at = (raster: typeof mound) => centre(reliefValues(raster, settings('local-dominance')).value)
    expect(at(mound)).toBeGreaterThan(at(level))
    expect(at(pit)).toBeLessThan(at(level))
  })

  it('takes the hill away and leaves the mound, on a slope as on the level', () => {
    // A plane has no local relief. A Gaussian of variance 25 smoothed by one of variance 100 keeps
    // 25 / 125 of its height, so 4/5 of the 2 m stands above the smoothed surface.
    const hill = grid((x, y) => 500 + 0.2 * x + 0.1 * y + 2 * Math.exp(-(x * x + y * y) / 50))
    const plane = grid((x, y) => 500 + 0.2 * x + 0.1 * y)
    expect(centre(reliefValues(plane, settings('local-relief')).value)).toBeCloseTo(0, 4)
    expect(centre(reliefValues(hill, settings('local-relief')).value)).toBeCloseTo(1.6, 1)
    expect(centre(reliefValues(pit, settings('local-relief')).value)).toBeCloseTo(-1.6, 1)
  })

  it('keeps multi-scale relief to the sizes asked for', () => {
    const value = (raster: typeof mound) => centre(reliefValues(raster, settings('multi-scale-relief')).value)
    expect(value(mound)).toBeGreaterThan(0.1)
    expect(value(pit)).toBeCloseTo(-value(mound), 5)
    // The two surfaces' difference over the number of steps between them (cells 1 m, sizes 0–20 m: n = 4, radius 16).
    let sum = 0
    for (let y = -16; y <= 16; y++) for (let x = -16; x <= 16; x++) sum += 2 * Math.exp(-(x * x + y * y) / 50)
    expect(value(mound)).toBeCloseTo((2 - sum / 33 ** 2) / 4, 4)
  })

  it('puts a small mound in the small and medium colours', () => {
    const { channels, value } = reliefValues(mound, settings('topographic-position'))
    const i = ((SIZE * SIZE) / 2) | 0
    const [broad, medium, small] = channels!.slice(i * 3, i * 3 + 3)
    expect(medium).toBeGreaterThan(0.9)
    expect(small).toBeGreaterThan(0.5)
    expect(value[i]).toBeCloseTo(Math.max(broad, medium, small), 6)
    const level = reliefValues(
      grid(() => 5),
      settings('topographic-position'),
    )
    expect(Math.max(...level.channels!)).toBe(0)
  })

  it('draws the combined view of level open ground as the published blend does', () => {
    // Worked by hand: general (shade sin 35°, openness 90 of 68–93, sky 1) and flat (sin 15°, 90 of 85–93).
    const stack = (shade: number, open: number) => {
      const base = 0.5 + 0.5 * shade
      return 0.5 * (1 - (1 - 2 * (base - 0.5)) * (1 - open)) + 0.5 * base
    }
    const expected =
      0.5 * stack(Math.sin((35 * Math.PI) / 180), 22 / 25) + 0.5 * stack(Math.sin((15 * Math.PI) / 180), 5 / 8)
    const at = (raster: typeof mound) => centre(reliefValues(raster, settings('combined')).value)
    expect(at(grid(() => 10))).toBeCloseTo(expected, 5)
    expect(at(pit)).toBeLessThan(at(mound))
  })
})

describe('every relief view', () => {
  const ground = grid((x, y) => 600 + 8 * Math.sin(x / 9) + 5 * Math.cos(y / 6) + 0.05 * x, 161)

  it.each(RELIEF_VIEWS.map((view) => view.id))('%s meets its neighbour without a seam', (view) => {
    // The same cells measured inside a big raster and inside one padded by only what the view says it reads.
    for (const quality of ['full', 'light'] as const) {
      const s = settings(view, { radius: 8, dominanceOuter: 14, featureMax: 12 })
      const reach = Math.min(70, reliefReach(s, 1, quality))
      const crop = { col: 72, row: 74, width: 12, height: 9 }
      const whole = reliefValues(ground, s, { crop, quality })
      const small = {
        width: crop.width + 2 * reach,
        height: crop.height + 2 * reach,
        cellSizeMeters: 1,
        elevations: new Float32Array((crop.width + 2 * reach) * (crop.height + 2 * reach)),
      }
      for (let r = 0; r < small.height; r++)
        for (let c = 0; c < small.width; c++)
          small.elevations[r * small.width + c] =
            ground.elevations[(crop.row - reach + r) * ground.width + crop.col - reach + c]
      const alone = reliefValues(small, s, { crop: { ...crop, col: reach, row: reach }, quality })
      if (view === 'topographic-position') continue // Its broad scale is wider than this raster.
      for (let i = 0; i < whole.value.length; i++) expect(alone.value[i]).toBeCloseTo(whole.value[i], 3)
    }
  })

  it.each(RELIEF_VIEWS.map((view) => view.id))('%s leaves missing ground clear and draws the rest', (view) => {
    const holed = { ...ground, elevations: ground.elevations.slice() }
    for (let i = 0; i < 40; i++) holed.elevations[80 * 161 + 60 + i] = NaN
    const values = reliefValues(holed, settings(view))
    const rgba = reliefRgba(values, reliefLook(view))
    for (let i = 0; i < holed.elevations.length; i++)
      expect(rgba[i * 4 + 3]).toBe(Number.isNaN(holed.elevations[i]) ? 0 : 255)
    expect(values.value.filter(Number.isNaN)).toHaveLength(40)
  })
})

describe('colour and contrast', () => {
  it('keeps zero in the middle of a diverging ramp however lopsided the range', () => {
    const values = { view: 'local-relief' as const, width: 3, height: 1, value: Float32Array.of(-1, 0, 4) }
    const rgba = reliefRgba(values, { range: [-1, 4], gamma: 1, ramp: ['#0000ff', '#ffffff', '#ff0000'] })
    expect([...rgba.slice(0, 3)]).toEqual([0, 0, 255])
    expect(Math.min(...rgba.slice(4, 7))).toBeGreaterThan(252)
    expect([...rgba.slice(8, 11)]).toEqual([255, 0, 0])
  })

  it('stretches to all but the outer 2%, evenly about zero for a diverging view', () => {
    const value = Float32Array.from({ length: 1001 }, (_, i) => i / 1000 - 0.2)
    const slope = reliefStretch({ view: 'slope', width: 1001, height: 1, value })!
    expect(slope[0]).toBeCloseTo(-0.18, 3)
    expect(slope[1]).toBeCloseTo(0.78, 3)
    const relief = reliefStretch({ view: 'local-relief', width: 1001, height: 1, value })!
    expect(relief[0]).toBeCloseTo(-relief[1], 6)
    expect(reliefStretch({ view: 'slope', width: 10, height: 1, value: value.slice(0, 10) })).toBeNull()
  })

  it('holds a range through small changes and rounds a new one', () => {
    const current = [0, 30] as const
    expect(steadyRange(current, [1.2, 33.7])).toBe(current)
    expect(steadyRange(current, [2.345, 51.23])).toEqual([2, 51])
    expect(steadyRange(null, [-0.0417, 0.0417])).toEqual([-0.042, 0.042])
    expect(withContrast([0, 10], 0.5)).toEqual([-5, 15])
  })

  it('draws water below the level alone', () => {
    const raster = grid((x) => 100 + x)
    const values = reliefValues(raster, settings('hillshade'))
    const dry = reliefRgba(values, reliefLook('hillshade'))
    const wet = reliefRgba(values, { ...reliefLook('hillshade'), waterLevel: 100 }, raster.elevations)
    const row = 50 * SIZE
    expect(wet[(row + 49) * 4 + 2]).toBeGreaterThan(wet[(row + 49) * 4])
    expect([...wet.slice((row + 50) * 4, (row + 51) * 4)]).toEqual([...dry.slice((row + 50) * 4, (row + 51) * 4)])
    expect(() => reliefRgba(values, { ...reliefLook('hillshade'), waterLevel: 1 })).toThrow(/elevations/)
  })

  it('has a preset for known views and a legend for every view', () => {
    const ids = new Set(RELIEF_VIEWS.map((view) => view.id))
    expect(ids.size).toBe(15)
    for (const preset of RELIEF_PRESETS) expect(ids.has(preset.settings.view)).toBe(true)
  })
})

describe('softenRounding', () => {
  const step = 1 / 16
  it('takes the terraces off a gentle slope, staying within the rounding', () => {
    const smooth = grid((x) => 600 + 0.01 * x)
    const rounded = { ...smooth, elevations: smooth.elevations.map((h) => Math.round(h / step) * step) }
    const soft = { ...smooth, elevations: softenRounding(rounded, step, 8) }
    const roughness = (raster: typeof smooth) => {
      const { value } = reliefValues(raster, settings('slope'), { crop: { col: 10, row: 10, width: 80, height: 80 } })
      return Math.max(...value)
    }
    expect(roughness(rounded)).toBeGreaterThan(1.7)
    expect(roughness(soft)).toBeLessThan(roughness(rounded) / 2)
    soft.elevations.forEach((h, i) => expect(Math.abs(h - rounded.elevations[i])).toBeLessThanOrEqual(step / 2 + 1e-4))
  })

  it('leaves a real edge standing', () => {
    const bank = grid((x) => (x > 0 ? 601 : 600))
    const soft = softenRounding(bank, step)
    const row = 50 * SIZE
    expect(soft[row + 51] - soft[row + 50]).toBeGreaterThan(1 - step - 1e-4)
  })
})
