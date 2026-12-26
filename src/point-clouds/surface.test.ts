import { expect, it } from 'vitest'
import { pointColumns, type PointCloud } from './cloud.js'
import { pointSurface, surfaceAngles } from './surface.js'

/** Points a metre apart on a plane that rises `east` and `north` a metre, but for those `hole` takes out. */
function plane(size: number, east: number, north: number, hole = (_x: number, _y: number) => false): PointCloud {
  const at: number[][] = []
  for (let y = 0; y <= size; y++) for (let x = 0; x <= size; x++) if (!hole(x, y)) at.push([x, y, 100 + x * east + y * north]) // prettier-ignore
  const cloud = { ...pointColumns(at.length, false), count: at.length, scale: [0.001, 0.001, 0.001], offset: [0, 0, 0], system: {}, files: [{ name: 'a', version: '1.4', format: 6, count: at.length, min: [0, 0, 100], max: [size, size, 200] }] } as PointCloud // prettier-ignore
  at.forEach(([x, y, z], i) => ([cloud.x[i], cloud.y[i], cloud.z[i]] = [x, y, z].map((v) => Math.round(v * 1000))))
  return cloud
}
const inside = ({ width, height }: { width: number; height: number }) => Math.floor(height / 2) * width + Math.floor(width / 2) // prettier-ignore

it('has the heights, the slope and the aspect of a plane', () => {
  const surface = pointSurface(plane(300, 1, 0), { most: 60 })
  expect(surface).toMatchObject({ width: 60, height: 60, left: 0, top: 300, cell: 5 })
  expect(surface.values[inside(surface)]).toBeCloseTo(100 + 152, 5)
  expect(surfaceAngles(surface, 'slope')[inside(surface)]).toBeCloseTo(45, 3)
  // It rises to the east, so it faces west; one that rises to the north faces south, and one to the north-west south-east.
  expect(surfaceAngles(surface, 'aspect')[inside(surface)]).toBeCloseTo(270, 3)
  const facing = (east: number, north: number) => { const s = pointSurface(plane(100, east, north), { most: 20 }); return surfaceAngles(s, 'aspect')[inside(s)] } // prettier-ignore
  expect(facing(0, 1)).toBeCloseTo(180, 3)
  expect(facing(-1, 1)).toBeCloseTo(135, 3)
  expect(facing(0, 0)).toBe(-1)
  // Heights in feet over metres.
  expect(surfaceAngles(surface, 'slope', 0.3048)[inside(surface)]).toBeCloseTo((Math.atan(0.3048) * 180) / Math.PI, 3)
})

it('fills gaps between points and leaves larger ones empty', () => {
  const cloud = plane(100, 0, 0, (x, y) => x > 30 && x < 60 && y > 30 && y < 60)
  const filled = pointSurface(cloud, { most: 50 })
  expect(filled.values.some(Number.isNaN)).toBe(false)
  const left = pointSurface(cloud, { most: 50, gap: 2 })
  expect(left.values[inside(left)]).toBeNaN()
  expect(pointSurface(cloud, { passes: (i) => cloud.x[i] < 50_000, most: 50, gap: 0 }).values.at(-1)).toBeNaN()
})
