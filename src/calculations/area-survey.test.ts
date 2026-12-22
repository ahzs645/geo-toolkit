import { describe, expect, it } from 'vitest'
import {
  areaOf,
  batteryFlights,
  bestBearing,
  cameraPlan,
  isSimpleRing,
  scannerSpacing,
  surveyArea,
} from './area-survey.js'
import { lineLength, metresBetween, pointOnBearing } from './corridor-geometry.js'
import { missionAt, missionMinutes } from './mission-plan.js'

const corner = [-120.92, 49.94] as const
/** A ring from metres east and north of the corner. */
const ring = (...at: [number, number][]) =>
  at.map(([x, y]) => pointOnBearing(pointOnBearing(corner, 90, x), 0, y)) as [number, number][]
const box = ring([0, 0], [300, 0], [300, 900], [0, 900])

describe('surveying a drawn area', () => {
  it('spaces lines and pictures by the camera, the height and the overlap', () => {
    const plan = cameraPlan({ sensorMm: [13.2, 8.8], focalMm: 8.8, pixels: [5472, 3648] }, 100, {
      side: 0.7,
      forward: 0.8,
    })
    expect(plan.footprint).toEqual([150, 100].map((value) => expect.closeTo(value, 6)))
    expect(plan.pixelM).toBeCloseTo(0.0274, 4)
    expect([plan.spacing, plan.interval]).toEqual([expect.closeTo(45, 6), expect.closeTo(20, 6)])
    expect(scannerSpacing(80, 90, 0.5)).toBeCloseTo(80)
    expect(() => scannerSpacing(80, 90, 1)).toThrow(RangeError)
  })
  it('runs its lines the long way', () => {
    expect(areaOf(box)).toBeCloseTo(270_000, -3)
    const survey = surveyArea(box, { spacing: 60 })
    expect(Math.min(survey.bearing, 180 - survey.bearing)).toBeCloseTo(0, 0)
    expect(survey.lines).toHaveLength(5)
    expect(survey.spacing).toBeCloseTo(60, 0)
    for (const line of survey.lines) expect(lineLength(line)).toBeCloseTo(900, -1)
    // Turns are as long as the gap, so the drone never flies a line twice.
    expect(lineLength(survey.route)).toBeCloseTo(5 * 900 + 4 * 60, -1)
  })
  it('finds the narrow way of a turned shape', () => {
    const turned = [0, 1, 2, 3].map((i) => {
      const [along, across] = [i === 1 || i === 2 ? 800 : 0, i > 1 ? 200 : 0]
      return pointOnBearing(pointOnBearing(corner, 40, along), 130, across)
    })
    expect(bestBearing(turned)).toBeCloseTo(40, 0)
  })
  it('starts from the end nearest the start point, whichever corner that is', () => {
    for (const point of box) {
      const start = pointOnBearing(point, 45, 10)
      const { route } = surveyArea(box, { spacing: 60, start })
      expect(metresBetween(route[0], point)).toBeLessThan(45)
    }
  })
  it('stays inside a shape with a dent, and refuses one that crosses itself', () => {
    const u = ring([0, 0], [900, 0], [900, 600], [600, 600], [600, 200], [300, 200], [300, 600], [0, 600])
    const survey = surveyArea(u, { spacing: 50, bearing: 90 })
    expect(survey.lines).toHaveLength(4 + 8 * 2)
    const flown = survey.lines.reduce((sum, line) => sum + lineLength(line), 0)
    expect(flown * survey.spacing).toBeCloseTo(areaOf(u), -4)
    const crossed = [box[0], box[2], box[1], box[3]]
    expect(isSimpleRing(crossed)).toBe(false)
    expect(isSimpleRing([...box, box[0]])).toBe(true)
    expect(() => surveyArea(crossed, { spacing: 50 })).toThrow(/cross/)
  })
  it('comes home before each battery is spent and misses nothing', () => {
    const base = pointOnBearing(corner, 225, 400)
    const { route } = surveyArea(box, { spacing: 20, start: base })
    const phases = batteryFlights(base, route, { speed: 8, transitSpeed: 15, battery: 12, change: 4 })!
    const flights = phases.filter(({ id }) => id.startsWith('survey')).length
    expect(flights).toBeGreaterThan(2)
    for (let n = 1; n <= flights; n++) {
      const air = phases.filter(({ id }) => id.endsWith(`-${n}`) && !id.startsWith('change'))
      expect(missionMinutes(air)).toBeLessThanOrEqual(12.01)
    }
    const surveyed = phases
      .filter(({ id }) => id.startsWith('survey'))
      .reduce((sum, { path }) => sum + lineLength(path!), 0)
    expect(surveyed).toBeCloseTo(lineLength(route), -1)
    expect(missionAt(phases, 1e6)).toMatchObject({ status: 'done' })
    expect(batteryFlights(base, route, { speed: 8, battery: 60 })).toHaveLength(3)
    expect(batteryFlights(pointOnBearing(corner, 225, 9000), route, { speed: 8, battery: 12 })).toBeNull()
  })
  it('counts the turns and the climbs against the battery', () => {
    const base = ring([-50, -50])[0]
    const { route } = surveyArea(box, { spacing: 60, start: base })
    const plain = batteryFlights(base, route, { speed: 10, battery: 60 })!
    const real = batteryFlights(base, route, { speed: 10, battery: 60, turn: 6, climb: 1 })!
    // Five lines: four turns of two corners each, one climb and one descent.
    expect(missionMinutes(real) - missionMinutes(plain)).toBeCloseTo((8 * 6) / 60 + 2, 5)
    let aloft = 0
    for (const phase of batteryFlights(base, route, { speed: 5, battery: 12, turn: 6, climb: 1 })!) {
      aloft = phase.id.startsWith('change') ? 0 : aloft + phase.minutes
      expect(aloft).toBeLessThanOrEqual(12 + 1e-6)
    }
    expect(() => batteryFlights(base, route, { speed: 5, battery: 12, turn: -1 })).toThrow(RangeError)
  })
})
