import { describe, expect, it } from 'vitest'
import { isStatement, parseOffset, parseStatement, printStatement } from './watch-statement.js'

const round = (text: string) => {
  const result = parseStatement(text)
  return result.ok ? printStatement(result.statement) : result.error
}

describe('watch statements', () => {
  it.each([
    "select latest flow, wind where place = 'coldwater'",
    "select max flow where place = 'coldwater' between '-7d' and 'now'",
    "select distance where place = '5L071' between 'now' and '+36h'",
    "watch flow at 'coldwater' above 166 m³/s",
    "watch distance at '5L071' below 1.5",
  ])('prints back what it read: %s', (text) => {
    expect(round(text)).toBe(text)
  })
  it('defaults to the latest reading, and to a series over a window', () => {
    expect(parseStatement('select flow')).toMatchObject({ ok: true, statement: { reduce: 'latest', place: null } })
    expect(parseStatement("SELECT Flow where place='x' between '-1d' and 'now';")).toMatchObject({
      statement: { reduce: 'series', metrics: ['flow'], window: { fromHours: -24, toHours: 0 } },
    })
  })
  it('says what is wrong', () => {
    expect(round("select flow where place = 'x' between 'now' and '-2d'")).toMatch(/ends before/)
    expect(round("select flow where place = 'x' between 'monday' and 'now'")).toMatch(/window/)
    expect(round('watch flow')).toMatch(/watch flow at/)
    expect(round('drop table')).toMatch(/select latest/)
  })
  it('tells a statement from plain words', () => {
    expect(isStatement(' Select flow')).toBe(true)
    expect(isStatement('What needs my attention?')).toBe(false)
    expect(parseOffset('+1.5d')).toBe(36)
  })
})
