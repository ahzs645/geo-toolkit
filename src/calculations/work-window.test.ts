import { expect, it } from 'vitest'
import { workHours, workWindows } from './work-window.js'

it('finds the runs of hours inside every limit', () => {
  const wind = [10, 20, 50, 20, 20, 20, null, 20]
  const hours = workHours(0, 8, [
    { id: 'wind', label: 'wind', value: (time) => wind[time], max: 40 },
    { id: 'light', label: 'dark', value: (time) => (time > 6 ? -5 : 20), min: 0 },
  ])
  expect(hours[2]).toMatchObject({ broken: ['wind'], open: false })
  expect(hours[6]).toMatchObject({ unknown: ['wind'], open: false })
  expect(hours[7].broken).toEqual(['light'])
  expect(workWindows(hours)).toEqual([
    { from: 0, hours: 2 },
    { from: 3, hours: 3 },
  ])
  expect(workWindows(hours, 3)).toEqual([{ from: 3, hours: 3 }])
  expect(workWindows([], 1)).toEqual([])
})
