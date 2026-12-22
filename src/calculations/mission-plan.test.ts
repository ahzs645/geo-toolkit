import { describe, expect, it } from 'vitest'
import { lineLength, pointOnBearing } from './corridor-geometry.js'
import { flightPhases, missionAt, missionDistance, missionMinutes, surveyBox, surveyCorridor } from './mission-plan.js'

const base = [-120.9, 49.86] as const
const site = pointOnBearing(base, 45, 3000)

describe('missions', () => {
  const survey = surveyBox(site, { along: 400, across: 200, spacing: 50, bearing: 0 })
  const phases = flightPhases(base, survey, 6, 12)
  it('covers the box in alternating lines', () => {
    expect(survey).toHaveLength(10)
    expect(lineLength(survey)).toBeCloseTo(5 * 400 + 4 * 50, -1)
  })
  it('walks through its phases', () => {
    const total = missionMinutes(phases)
    expect(missionAt(phases, -3)).toMatchObject({ status: 'planned', share: 0, position: [...base] })
    const middle = missionAt(phases, phases[0].minutes + phases[1].minutes / 2)
    expect(middle).toMatchObject({ status: 'running', phaseIndex: 1 })
    expect(middle.phaseShare).toBeCloseTo(0.5)
    const end = missionAt(phases, total + 9)
    expect(end.status).toBe('done')
    expect(end.position?.[0]).toBeCloseTo(base[0], 6)
    expect(missionDistance(phases)).toBeGreaterThan(6000)
  })
  it('stays where the last path ended during a phase on site', () => {
    const crew = [
      { id: 'drive', label: 'Drive out', minutes: 20, path: [base, site] },
      { id: 'work', label: 'On site', minutes: 60 },
    ]
    expect(missionAt(crew, 45).position).toEqual(site)
    expect(() => missionAt([], 1)).toThrow(RangeError)
  })
  it('flies a corridor up and back', () => {
    const passes = surveyCorridor([base, site], 60, 30)
    expect(passes).toHaveLength(6)
    expect(surveyCorridor([base, site], 0, 30)).toHaveLength(2)
  })
})
