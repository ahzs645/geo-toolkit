import { describe, expect, it } from 'vitest'
import type { GroundWindow } from './dem-grid.js'
import {
  checkClosedMesh,
  groundBlock,
  groundElevationAt,
  GROUND_BLOCK_VERTICES,
  type GroundBlock,
} from './ground-block.js'

/** A window whose elevation is a function of metres east and north of its centre. */
function ground(
  size: number,
  cell: number,
  height: (x: number, y: number) => number,
  offset: readonly [number, number] = [0, 0],
): GroundWindow {
  const centerCell = [(size - 1) / 2 + offset[0], (size - 1) / 2 + offset[1]] as const
  return {
    width: size,
    height: size,
    cellSizeMeters: cell,
    center: [-1.8575, 51.4157],
    bounds: [-1.86, 51.41, -1.85, 51.42],
    centerCell,
    demZoom: 15,
    elevations: Float32Array.from({ length: size * size }, (_, i) =>
      height(((i % size) - centerCell[0]) * cell, (centerCell[1] - Math.floor(i / size)) * cell),
    ),
  }
}

const meshes = (b: GroundBlock) => [b.top, b.sides]
const rough = (x: number, y: number) => 120 + 6 * Math.sin(x / 7) * Math.cos(y / 11) + 0.05 * x

describe('groundBlock', () => {
  it.each([
    ['round', [0, 0], {}],
    ['round', [0.37, -0.21], {}],
    ['round', [0.5, 0.5], { maxVertices: 900 }],
    ['round', [0.1, 0.4], { radiusMeters: 33.3 }],
    ['round', [-0.45, 0.02], { stepMeters: 7.7, exaggeration: 3 }],
    ['square', [0, 0], {}],
    ['square', [0.37, -0.21], { maxVertices: 900 }],
    ['square', [0.49, 0.1], { radiusMeters: 41, exaggeration: 0.5 }],
  ] as const)(
    'is closed, faces outwards and has no collapsed triangles (%s, centre %j, %j)',
    (shape, offset, options) => {
      const block = groundBlock(ground(101, 1.5, rough, offset), { shape, ...options })!
      const report = checkClosedMesh(meshes(block))
      expect(report).toMatchObject({ closed: true, badEdges: 0, collapsed: 0 })
      expect(report.volume).toBeGreaterThan(0)
      // Every top face looks up; every base vertex is at z 0.
      const { positions: p, indices } = block.top
      for (let t = 0; t < indices.length; t += 3) {
        const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3]
        expect((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a])).toBeGreaterThan(0)
      }
      expect(block.sides.positions[2]).toBe(0)
    },
  )

  it('stays closed for many radii and steps, where the rim passes on, beside and between grid corners', () => {
    const w = ground(61, 1, rough, [0.23, 0.31])
    for (let radius = 4; radius < 29; radius += 0.173)
      for (const step of [0, 1.4, 2]) {
        const report = checkClosedMesh(meshes(groundBlock(w, { radiusMeters: radius, stepMeters: step })!))
        expect([radius, step, report.badEdges, report.collapsed]).toEqual([radius, step, 0, 0])
      }
  })

  it('holds the volume of a round bowl and a square ramp', () => {
    // A paraboloid h = r²/80 to R = 60 m on a 10 m base: πR²(10 + R²/160).
    const bowl = groundBlock(
      ground(241, 0.5, (x, y) => 200 + (x * x + y * y) / 80),
      { radiusMeters: 58, baseDepthMeters: 10 },
    )!
    expect(bowl.radiusMeters).toBeCloseTo(58, 9)
    const volume = Math.PI * 58 ** 2 * (10 + 58 ** 2 / 160)
    expect(checkClosedMesh(meshes(bowl)).volume / volume).toBeCloseTo(1, 3)
    // Heights drawn 4× make 4× the volume, base and all.
    const tall = groundBlock(
      ground(241, 0.5, (x, y) => 200 + (x * x + y * y) / 80),
      { radiusMeters: 58, baseDepthMeters: 10, exaggeration: 4 },
    )!
    expect(checkClosedMesh(meshes(tall)).volume / volume / 4).toBeCloseTo(1, 3)
    // A plane is exact: 100 m square, mean height 25 m above a 5 m base.
    const ramp = groundBlock(
      ground(101, 1, (x) => 50 + x / 2),
      { shape: 'square', baseDepthMeters: 5 },
    )!
    expect(ramp.radiusMeters).toBe(50)
    expect(checkClosedMesh(meshes(ramp)).volume).toBeCloseTo(100 * 100 * 30, 0)
    expect([ramp.minElevation, ramp.maxElevation, ramp.baseElevation]).toEqual([25, 75, 20])
  })

  it('puts east at +x, north at +y, the base at z 0, and the picture north up', () => {
    // Highest in the north-east corner.
    const b = groundBlock(
      ground(41, 2, (x, y) => 100 + x / 10 + y / 5),
      { shape: 'square', baseDepthMeters: 1, exaggeration: 2 },
    )!
    const { positions: p, uvs, normals } = b.top
    let best = 0
    for (let v = 0; v < p.length / 3; v++) if (p[v * 3 + 2] > p[best * 3 + 2]) best = v
    expect([p[best * 3], p[best * 3 + 1]]).toEqual([40, 40])
    expect(p[best * 3 + 2]).toBeCloseTo((24 + 1) * 2, 3)
    expect(uvs[best * 2]).toBeCloseTo(40.5 / 41, 6)
    expect(uvs[best * 2 + 1]).toBeCloseTo(0.5 / 41, 6)
    // z = 2(x/10 + y/5): the normal is (−0.2, −0.4, 1) made unit.
    const length = Math.hypot(0.2, 0.4, 1)
    expect(normals[0]).toBeCloseTo(-0.2 / length, 4)
    expect(normals[1]).toBeCloseTo(-0.4 / length, 4)
    expect(normals[2]).toBeCloseTo(1 / length, 4)
  })

  it('keeps every rim vertex of a round block on the circle and walls facing out', () => {
    const { sides, radiusMeters } = groundBlock(ground(81, 1, rough, [0.2, -0.3]), { radiusMeters: 35 })!
    for (let v = 1; v < sides.positions.length / 3; v++) {
      const [x, y] = [sides.positions[v * 3], sides.positions[v * 3 + 1]]
      expect(Math.abs(Math.hypot(x, y) - radiusMeters)).toBeLessThan(0.031)
      if (sides.normals[v * 3 + 2] === 0)
        expect(x * sides.normals[v * 3] + y * sides.normals[v * 3 + 1]).toBeGreaterThan(0)
    }
  })

  it('stays within the budget of a phone and a desktop, and reads cells as they are when it can', () => {
    const w = ground(1025, 0.75, rough)
    for (const maxVertices of [GROUND_BLOCK_VERTICES.phone, GROUND_BLOCK_VERTICES.desktop])
      for (const shape of ['round', 'square'] as const) {
        const b = groundBlock(w, { maxVertices, shape })!
        const count = b.top.positions.length / 3
        expect(count).toBeLessThanOrEqual(maxVertices * 1.005)
        expect(count).toBeGreaterThan(maxVertices * 0.95)
      }
    const small = ground(101, 0.75, rough)
    const b = groundBlock(small, { shape: 'square', baseDepthMeters: 1 })!
    expect(b.stepMeters).toBe(0.75)
    expect(b.top.positions.length / 3).toBe(101 * 101)
    expect(groundBlock(small, { stepMeters: 3 })!.stepMeters).toBe(3)
  })

  it('closes holes with a sheet between the ground round them, never a spike', () => {
    const w = ground(101, 1, (x, y) => 300 + x / 4 + y / 10)
    for (let r = 30; r < 55; r++) for (let c = 40; c < 60; c++) w.elevations[r * 101 + c] = NaN
    w.elevations[50 * 101 + 97] = NaN
    const b = groundBlock(w, { baseDepthMeters: 2 })!
    expect(checkClosedMesh(meshes(b)).closed).toBe(true)
    expect(b.filledShare).toBeCloseTo(501 / (Math.PI * 2500), 2)
    // The sheet over a hole in a plane is the plane.
    const p = b.top.positions
    let worst = 0
    for (let v = 0; v < p.length / 3; v++)
      worst = Math.max(worst, Math.abs(b.baseElevation + p[v * 3 + 2] - (300 + p[v * 3] / 4 + p[v * 3 + 1] / 10)))
    expect(worst).toBeLessThan(0.6)
    w.elevations.fill(NaN)
    expect(groundBlock(w)).toBeNull()
    expect(groundBlock(ground(5, 1, rough))).toBeNull()
  })

  it('reads elevations between cells and at the edge', () => {
    const w = ground(11, 1, (x, y) => 10 + x + 2 * y)
    expect(groundElevationAt(w, 5.25, 4.5)).toBeCloseTo(10 + 0.25 + 1, 5)
    expect(groundElevationAt(w, -3, 5)).toBe(5)
    w.elevations[5 * 11 + 5] = NaN
    expect(groundElevationAt(w, 5, 5)).toBeNaN()
    expect(groundElevationAt(w, 5.5, 5)).toBe(11)
  })
})

describe('checkClosedMesh', () => {
  const cube = {
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
    indices: [
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ],
  }
  it('passes a cube and catches a missing, a turned and a doubled face', () => {
    expect(checkClosedMesh([cube])).toEqual({ closed: true, triangles: 12, badEdges: 0, collapsed: 0, volume: 1 })
    expect(checkClosedMesh([{ ...cube, indices: cube.indices.slice(3) }])).toMatchObject({ closed: false, badEdges: 3 })
    expect(checkClosedMesh([{ ...cube, indices: [0, 1, 2, ...cube.indices.slice(3)] }]).badEdges).toBe(3)
    expect(checkClosedMesh([{ ...cube, indices: [...cube.indices, 0, 2, 1] }]).closed).toBe(false)
  })
})
