import { expect, it } from 'vitest'
import { buildingTimeline } from './timeline.js'

it('weights the recorded share by clipped footprint, groups dates and preserves uncertainty', () => {
  const input = [
    { footprintM2: 20, year: 2025 },
    { footprintM2: 10, year: 1900 },
    { footprintM2: 30, year: 2025 },
    { footprintM2: 20, year: null },
    { footprintM2: 10, year: 0 },
    { footprintM2: 10, year: 2001.5 },
    { footprintM2: NaN, year: 1990 },
    { footprintM2: 0, year: 1980 },
  ]
  expect(buildingTimeline(input)).toEqual({
    footprintM2: 100,
    datedShare: 0.6,
    undatedCount: 3,
    cohorts: [
      { year: 1900, count: 1, footprintM2: 10, cumulativeCount: 1, cumulativeFootprintM2: 10 },
      { year: 2025, count: 2, footprintM2: 50, cumulativeCount: 3, cumulativeFootprintM2: 60 },
    ],
  })
  expect(buildingTimeline([]).datedShare).toBeNull()
  expect(buildingTimeline([{ footprintM2: 1 }]).datedShare).toBe(0)
})
