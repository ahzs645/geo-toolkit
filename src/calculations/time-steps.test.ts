import { expect, it } from 'vitest'
import { addTime, floorTime, parseTime, snapTime, timeBetween, timeText, timeUnitFor } from './time-steps.js'

const at = (text: string) => Date.parse(text + (text.length > 10 ? 'Z' : 'T00:00:00Z'))
it('reads dates, years and times as tables write them', () => {
  for (const text of [
    '1997',
    1997,
    '199701',
    '19970101',
    '1997/01/01',
    '1/1/1997',
    '1997-01-01T00:00:00',
    '1997-01-01 00:00:00.000',
  ])
    expect(parseTime(text), String(text)).toBe(at('1997-01-01'))
  expect(parseTime('6/5/1997 2:30 PM')).toBe(at('1997-06-05T14:30:00'))
  for (const text of [null, undefined, '', 'soon', 12, '1997-13-01', true]) expect(parseTime(text)).toBeNull()
})
it('adds and measures calendar units', () => {
  expect(addTime(at('2024-01-31'), { value: 1, unit: 'Months' })).toBe(at('2024-02-29'))
  expect(addTime(at('2024-02-29'), { value: -1, unit: 'Years' })).toBe(at('2023-02-28'))
  expect(timeBetween(at('1997-01-01'), at('2017-01-01'), 'Years')).toBe(20)
  expect(timeBetween(at('2017-01-01'), at('1997-01-01'), 'Years')).toBe(-20)
  expect(timeBetween(at('2024-01-15'), at('2024-01-22'), 'Days')).toBe(7)
})
it('goes to the start of a unit', () => {
  expect(floorTime(at('1997-06-05'), 'Decades')).toBe(at('1990-01-01'))
  expect(floorTime(at('2024-05-31'), 'Weeks')).toBe(at('2024-05-26'))
  expect(snapTime(at('1997-11-05'), 'Years')).toBe(at('1998-01-01'))
  expect(timeUnitFor([at('1997-01-01'), at('2017-01-01')])).toBe('Years')
})
it('writes a time no longer than it needs', () => {
  expect(timeText(at('1997-01-01'), 'Years')).toBe('1997')
  expect(timeText(at('1997-02-01'), 'Months')).toBe('Feb 1997')
  expect(timeText(at('1997-02-03'), 'Months')).toBe('1997-02-03')
  expect(timeText(at('1997-02-03T04:05:00'))).toBe('1997-02-03 04:05')
})
