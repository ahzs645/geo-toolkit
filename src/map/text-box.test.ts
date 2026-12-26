import { describe, expect, it } from 'vitest'
import { boxAnchor, boxAt, boxOf, boxRing, fromPlane, lettersAlong, planeStretch, toPlane } from './text-box.js'

const near = (a: number[], b: number[]) => a.forEach((n, i) => expect(n).toBeCloseTo(b[i], 6))

describe('the plane of the map', () => {
  it('goes there and back', () => {
    near(fromPlane(toPlane([-122.5, 53.25])), [-122.5, 53.25])
    expect(toPlane([180, 0])[0]).toBeCloseTo(20037508.34, 1)
    expect(planeStretch(60)).toBeCloseTo(2)
  })
})

describe('boxes', () => {
  it('lines a text up with a point, turned or not', () => {
    const size = { width: 10, height: 4 }
    near(boxAt([0, 0], { ...size, angle: 0 }, 'left', 'top').center, [5, -2])
    const turned = boxAt([1, 1], { ...size, angle: 90 }, 'right', 'bottom')
    near(turned.center, [-1, -4])
    near(boxAnchor(turned, 'right', 'bottom'), [1, 1])
  })
  it('finds a box again from its ring, whatever corner comes first', () => {
    const box = { center: [20, 30], width: 12, height: 3, angle: 25 }
    const ring = boxRing(box)
    for (let first = 0; first < 4; first++) {
      const corners = [0, 1, 2, 3].map((i) => ring[(first + i) % 4])
      for (const order of [corners, [...corners].reverse()]) {
        const found = boxOf([...order, order[0]], 20)!
        near([...found.center, found.width, found.height, found.angle], [20, 30, 12, 3, 25])
      }
    }
    expect(boxOf(boxRing({ ...box, angle: 180 }), 170)!.angle).toBeCloseTo(180)
  })
  it('is null for a ring that is no box', () => {
    expect(boxOf([[0, 0], [1, 0], [1, 1], [0, 0]])).toBeNull() // prettier-ignore
    expect(boxOf([[0, 0], [0, 0], [1, 1], [0, 1], [0, 0]])).toBeNull() // prettier-ignore
  })
})

describe('lettersAlong', () => {
  const two = () => 2
  it('follows a bend and goes on straight past the end', () => {
    const letters = lettersAlong('abcd', [[[0, 0], [4, 0], [4, 2]]], two) // prettier-ignore
    expect(letters.map((l) => l.text).join('')).toBe('abcd')
    near(
      letters.flatMap((l) => [...l.at, l.angle]),
      [1, 0, 0, 3, 0, 0, 4, 1, 90, 4, 3, 90],
    )
  })
  it('gives each word its own line where there is one for each', () => {
    const letters = lettersAlong('ab c', [[[0, 0], [9, 0]], [[100, 0], [109, 0]]], two) // prettier-ignore
    expect(letters.map((l) => l.at[0])).toEqual([1, 3, 101])
    expect(lettersAlong('a b c', [[[0, 0], [9, 0]], [[100, 0], [109, 0]]], two).map((l) => l.at[0])).toEqual([1, 5, 9]) // prettier-ignore
  })
  it('does without a line it can use', () => {
    expect(lettersAlong('ab', [[[0, 0]]], two)).toEqual([])
    expect(lettersAlong('ab', [[[1, 1], [1, 1]]], two)).toEqual([]) // prettier-ignore
  })
})
