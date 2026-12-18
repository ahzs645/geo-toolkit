import { describe, expect, it } from 'vitest'
import { regularColumns } from './TimelineColumnChart.js'

const hour = 3_600_000

describe('regular timeline columns', () => {
  it('keeps every step, leaving a missing one null and a zero a value', () => {
    const rows = regularColumns(
      [
        { x: 0, y: 2 },
        { x: hour, y: 0 },
        { x: 3 * hour, y: 7 },
      ],
      hour,
    )
    expect(rows).toEqual([
      { x: 0, y: 2 },
      { x: hour, y: 0 },
      { x: 2 * hour, y: null },
      { x: 3 * hour, y: 7 },
    ])
  })

  it('drops an observation off the step grid instead of moving it', () => {
    expect(
      regularColumns(
        [
          { x: 0, y: 1 },
          { x: hour / 2, y: 5 },
          { x: hour, y: 3 },
        ],
        hour,
      ),
    ).toEqual([
      { x: 0, y: 1 },
      { x: hour, y: 3 },
    ])
  })

  it('returns nothing for an empty series or a step that is not positive', () => {
    expect(regularColumns([], hour)).toEqual([])
    expect(regularColumns([{ x: 0, y: 1 }], 0)).toEqual([])
  })
})
