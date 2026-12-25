import { describe, expect, it } from 'vitest'
import { controlPointsText, fitTransformation, readControlPoints, readWorldFile, transformedPlace, transformGrid, type ControlPoint, type GridPlace } from './georeference.js' // prettier-ignore

const given = [
  [12, -15, 500012, 6000040], [980, -22, 501935, 5999985], [1002, -775, 502010, 5998515], [25, -790, 500050, 5998450],
  [500, -400, 501010, 5999230], [250, -600, 500500, 5998850], [760, -180, 501520, 5999680], [330, -120, 500660, 5999800],
  [620, -690, 501250, 5998650], [870, -520, 501750, 5999010], [120, -420, 500230, 5999200],
] // prettier-ignore
const points = given.map(([a, b, x, y]): ControlPoint => ({ from: [a, b], to: [x, y] }))
/** Where GDAL 3.8 takes three places with the same points. */
const gdal = {
  affine: [[400, -300, 500795.9742, 5999443.5249], [50, -50, 500088.7437, 5999944.7285], [900, -700, 501807.3282, 5998641.705]],
  polynomial2: [[400, -300, 500803.443, 5999437.9138], [50, -50, 500088.8353, 5999963.5819], [900, -700, 501809.0433, 5998653.5864]],
  polynomial3: [[400, -300, 500813.0386, 5999432.5266], [50, -50, 500095.565, 5999959.4501], [900, -700, 501800.7029, 5998657.7436]],
  spline: [[400, -300, 500805.1507, 5999433.1283], [50, -50, 500089.3587, 5999965.1162], [900, -700, 501808.9356, 5998655.1363]],
} as const // prettier-ignore

describe('fitTransformation', () => {
  it.each(Object.entries(gdal))('places %s as GDAL does', (kind, places) => {
    const fitted = fitTransformation(points, kind as keyof typeof gdal)!
    for (const [a, b, x, y] of places) {
      const at = fitted.forward(a, b)
      expect(at[0]).toBeCloseTo(x, 2)
      expect(at[1]).toBeCloseTo(y, 2)
    }
  })
  it('finds a known turn, size and shift, and the exact way back', () => {
    const turned = (x: number, y: number): [number, number] => [2 * x - 0.5 * y + 100, 0.5 * x + 2 * y - 40]
    const some = [[0, 0], [10, 0], [3, 7]].map(([x, y]): ControlPoint => ({ from: [x, y], to: turned(x, y) })) // prettier-ignore
    for (const kind of ['similarity', 'affine'] as const) {
      const fitted = fitTransformation(some, kind)!
      expect(fitted.rms).toBeLessThan(1e-9)
      expect(fitted.forward(20, 5)[0]).toBeCloseTo(turned(20, 5)[0], 8)
      expect(fitted.inverse(...turned(20, 5))[0]).toBeCloseTo(20, 8)
    }
  })
  it('straightens a view in perspective', () => {
    const seen = (x: number, y: number): [number, number] => {
      const depth = 1 + 0.002 * x + 0.001 * y
      return [(3 * x + y + 5) / depth, (2 * y - x) / depth]
    }
    const some = [[0, 0], [100, 0], [100, 100], [0, 100]].map(([x, y]): ControlPoint => ({ from: [x, y], to: seen(x, y) })) // prettier-ignore
    const fitted = fitTransformation(some, 'projective')!
    expect(fitted.forward(40, 60)[0]).toBeCloseTo(seen(40, 60)[0], 6)
    expect(fitted.inverse(...seen(40, 60))[1]).toBeCloseTo(60, 6)
  })
  it('passes a spline through every point, and gives residuals where a plane cannot', () => {
    expect(fitTransformation(points, 'spline')!.rms).toBeLessThan(1e-5)
    const { residuals, rms } = fitTransformation(points, 'affine')!
    expect(residuals).toHaveLength(points.length)
    expect(rms).toBeCloseTo(Math.sqrt(residuals.reduce((s, r) => s + r[0] ** 2 + r[1] ** 2, 0) / points.length), 9) // prettier-ignore
  })
  it('refuses too few points, and points in a line', () => {
    expect(fitTransformation(points.slice(0, 2), 'affine')).toBeNull()
    expect(fitTransformation([0, 1, 2].map((i) => ({ from: [i, i], to: [i * 2, i * 2] })), 'affine')).toBeNull() // prettier-ignore
    expect(fitTransformation([], 'shift')).toBeNull()
  })
})

describe('transformGrid', () => {
  const from: GridPlace = { width: 40, height: 30, left: 0, top: 0, cellX: 1, cellY: 1 }
  const cells = Float32Array.from({ length: 1200 }, (_, i) => i)
  it('keeps each cell when a grid is only moved and made larger', () => {
    const fitted = fitTransformation([{ from: [0, 0], to: [1000, 2000] }, { from: [40, -30], to: [1080, 1940] }], 'similarity')! // prettier-ignore
    const place = transformedPlace(from, fitted)
    expect([place.width, place.height]).toEqual([40, 30])
    expect([place.left, place.top, place.cellX].map((v) => +v.toFixed(6))).toEqual([1000, 2000, 2])
    expect(transformGrid([cells], from, fitted, place)[0]).toEqual(cells)
  })
  it('turns a grid a quarter, and leaves cells outside empty', () => {
    const quarter = fitTransformation([{ from: [0, 0], to: [0, 0] }, { from: [40, 0], to: [0, 40] }], 'similarity')! // prettier-ignore
    const place = transformedPlace(from, quarter)
    expect([place.width, place.height]).toEqual([30, 40])
    // The first row runs up the left side.
    const [turned] = transformGrid([cells], from, quarter, place)
    expect(turned[39 * 30]).toBe(0)
    expect(turned[0]).toBe(39)
    const slant = fitTransformation([{ from: [0, 0], to: [0, 0] }, { from: [40, 0], to: [40, 20] }], 'similarity')! // prettier-ignore
    const wide = transformedPlace(from, slant)
    expect(transformGrid([cells], from, slant, wide)[0].filter(Number.isNaN).length).toBeGreaterThan(300)
    expect(transformedPlace(from, slant, 100).width).toBeLessThan(wide.width / 2)
  })
})

it('writes control points and reads them back', () => {
  const text = controlPointsText(points.slice(0, 2))
  expect(text.split('\r\n')[0]).toBe('12.000000\t-15.000000\t500012.000000\t6000040.000000')
  expect(readControlPoints(text)).toEqual(points.slice(0, 2))
  expect(readControlPoints('1\t2\t3\t4\t0.5\n')).toEqual([{ from: [1, 2], to: [3, 4] }])
  expect(readControlPoints('a b c d')).toBeNull()
  expect(readControlPoints('')).toBeNull()
})

it('reads a world file, also a turned one', () => {
  const plain = readWorldFile('2\n0\n0\n-2\n500001\n5999999\n')!
  expect(plain.upright).toBe(true)
  expect(plain.forward(0, 0)).toEqual([500000, 6000000])
  expect(plain.forward(10, -5)).toEqual([500020, 5999990])
  const turned = readWorldFile('1.5 0.5 0.5 -1.5 100 200')!
  expect(turned.upright).toBe(false)
  const [x, y] = turned.inverse(...turned.forward(7, -3))
  expect([x, y].map((v) => +v.toFixed(9))).toEqual([7, -3])
  expect(readWorldFile('1 2 3')).toBeNull()
})
