import { expect, it } from 'vitest'
import { powerAssembly, powerStages } from './power-assembly'
import { powerRoute, type Support } from './power-lines'

const frame: Support = {
  point: [12, 52],
  design: 'delta',
  height: 30,
  attachments: [
    [-10, 24],
    [0, 24],
    [10, 24],
  ],
  sag: [6, 7, 8],
}
const route = powerRoute([
  frame,
  { ...frame, point: [12.002, 52] },
  { ...frame, point: [12.002, 52.004], sag: undefined },
])
it('reuses wire sockets at a bend in a centred metre frame and retains the terrain slope', () => {
  const plan = powerAssembly(route, 1, { start: 220, end: 210 }, 20)
  expect(plan.origin).toEqual([12.002, 52, 220])
  expect(plan.stages).toEqual(powerStages)
  expect(plan.rise).toBe(-10)
  expect(plan.sockets[0].point[2]).toBeCloseTo(-Math.sqrt(50))
  for (let i = 0; i < 3; i++) {
    const wire = plan.pieces.filter((piece) => piece.band === i)
    expect(wire).toHaveLength(20)
    expect(wire[0].a).toEqual(plan.sockets[i].point)
    expect(wire[19].b).toEqual(plan.sockets[i + 3].point)
    expect(wire[9].b[1]).toBeCloseTo(19 - frame.sag![i])
  }
  expect(new Set(plan.pieces.map((p) => p.id)).size).toEqual(plan.pieces.length)
  expect(plan.pieces.every((p) => [...p.a, ...p.b].every(Number.isFinite))).toBe(true)
})
it.each(['delta', 'lattice', 'pole'] as const)('plans a standalone %s with feet under the legs', (design) => {
  const path = powerRoute([{ ...frame, design, sag: undefined }])
  const { stages, pieces, span } = powerAssembly(path, 0, { start: 600 })
  expect(span).toBeNull()
  expect(stages).not.toContain('conductor')
  const feet = pieces.filter((p) => p.role === 'footing')
  expect(feet).toHaveLength(design === 'delta' ? 8 : design === 'lattice' ? 4 : 1)
  for (const foot of feet) expect(pieces.some((p) => p.role === 'frame' && p.a === foot.b)).toBe(true)
  expect(pieces.some((p) => p.role === 'crossarm')).toBe(true)
})
it('respects missing ground, terminal supports, and explicit breaks', () => {
  expect(powerAssembly(route, 0, { start: 0, end: null }).span).toBeNull()
  expect(powerAssembly(route, 2, { start: 0, end: 10 }).span).toBeNull()
  const gap = powerRoute([
    { ...frame, sag: undefined },
    { ...frame, point: [12, 52.001], sag: undefined },
  ])
  expect(powerAssembly(gap, 0, { start: 0, end: 3 }).sockets).toHaveLength(3)
  expect(() => powerAssembly(route, 0, { start: NaN })).toThrow()
  expect(() => powerAssembly(route, 3, { start: 0 })).toThrow()
})
