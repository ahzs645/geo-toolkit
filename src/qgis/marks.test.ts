import { expect, it } from 'vitest'
import { placesAlong } from './marks.js'

const run: [number, number][] = [[0, 0], [10, 0], [10, 0], [10, 10]] // prettier-ignore
const at = (where: string, interval = 0) => placesAlong(run, where, interval).map((p) => p.map((n) => +n.toFixed(6)))
const up = +(Math.PI / 2).toFixed(6)

it('places markers along a line', () => {
  expect(at('first')).toEqual([[0, 0, 0]])
  expect(at('last')).toEqual([[10, 10, up]])
  expect(at('centre')).toEqual([[10, 0, 0]])
  expect(at('middle')).toEqual([[5, 0, 0], [10, 5, up]]) // prettier-ignore
  expect(at('vertex')).toEqual([[0, 0, 0], [10, 0, +(Math.PI / 4).toFixed(6)], [10, 10, up]]) // prettier-ignore
  expect(at('every', 8)).toEqual([[0, 0, 0], [8, 0, 0], [10, 6, up]]) // prettier-ignore
  expect(placesAlong([[1, 1], [1, 1]], 'first')).toEqual([]) // prettier-ignore
})
