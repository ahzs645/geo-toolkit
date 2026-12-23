import type { Position } from 'geojson'

/** Twice the signed area, from the first vertex so that large coordinates keep their precision. */
export function ringArea2(ring: Position[]): number {
  const [x0, y0] = ring[0]
  let sum = 0
  let ax = 0
  let ay = 0
  for (let i = 1; i < ring.length; i++) {
    const bx = ring[i][0] - x0
    const by = ring[i][1] - y0
    sum += ax * by - bx * ay
    ax = bx
    ay = by
  }
  return sum
}

type Shell = { rings: Position[][]; box: number[]; size: number }

function boxOf(ring: Position[]): number[] {
  const box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const p of ring) {
    const x = p[0]
    const y = p[1]
    if (x < box[0]) box[0] = x
    if (y < box[1]) box[1] = y
    if (x > box[2]) box[2] = x
    if (y > box[3]) box[3] = y
  }
  return box
}
const covers = (a: number[], b: number[]) => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3]

/** 1 inside, -1 outside, 0 on the ring itself. Written out plainly: it runs for every edge around every hole. */
function side(ring: Position[], x: number, y: number): number {
  let inside = false
  let a = ring[0]
  for (let i = 1; i < ring.length; i++) {
    const b = ring[i]
    const ay = a[1]
    const by = b[1]
    if ((ay <= y || by <= y) && (ay >= y || by >= y)) {
      const ax = a[0]
      const bx = b[0]
      const turn = (bx - ax) * (y - ay) - (by - ay) * (x - ax)
      // Level with the edge: on it when between its ends.
      if (turn === 0 && (ax <= x || bx <= x) && (ax >= x || bx >= x)) return 0
      if (ay > y !== by > y && turn > 0 === by > ay) inside = !inside
    }
    a = b
  }
  return inside ? 1 : -1
}

/** Whether a hole lies in a shell: decided by its first vertex, or edge middle, that is not on the shell. */
function contains(shell: Position[], hole: Position[]): boolean {
  for (const [x, y] of hole) {
    const where = side(shell, x, y)
    if (where) return where > 0
  }
  for (let i = 1; i < hole.length; i++) {
    const where = side(shell, (hole[i - 1][0] + hole[i][0]) / 2, (hole[i - 1][1] + hole[i][1]) / 2)
    if (where) return where > 0
  }
  return true
}

/**
 * Polygons by nesting alone: a ring inside an even number of others is an area, inside an odd number a hole.
 * Null when no ring is inside another.
 */
function byNesting(rings: Position[][]): Position[][][] | null {
  const sized = rings.map((ring) => ({ ring, box: boxOf(ring), size: Math.abs(ringArea2(ring)) }))
  sized.sort((a, b) => b.size - a.size)
  let nested = false
  const shells: Array<{ rings: Position[][]; box: number[] }> = []
  sized.forEach(({ ring, box }, i) => {
    let depth = 0
    for (let k = 0; k < i; k++) if (covers(sized[k].box, box) && contains(sized[k].ring, ring)) depth++
    if (depth) nested = true
    // Largest first, so the last area that holds a hole is the smallest one.
    const home = depth % 2 ? shells.filter((s) => covers(s.box, box) && contains(s.rings[0], ring)).pop() : undefined
    if (home) home.rings.push(ring)
    else shells.push({ rings: [ring], box })
  })
  if (!nested) return null
  for (const { rings } of shells)
    rings.forEach((ring, i) => {
      if (ringArea2(ring) > 0 !== (i === 0)) ring.reverse()
    })
  return shells.map((shell) => shell.rings)
}

/**
 * Polygons from a shape's rings. ArcGIS stores outer rings clockwise and holes counterclockwise, each hole
 * usually after its outer ring; a hole that is not inside that one is given to the smallest ring that holds
 * it. Where the directions make no sense (a hole inside nothing, or areas inside areas), nesting decides.
 * Returned as GeoJSON wants them: outer rings counterclockwise, holes clockwise.
 */
export function polygonsFromRings(all: Position[][]): Position[][][] {
  const rings = all.filter((ring) => ring.length > 3)
  const shells: Shell[] = []
  const holes: Array<{ ring: Position[]; after: number }> = []
  for (const ring of rings) {
    const area = ringArea2(ring)
    if (area > 0) holes.push({ ring, after: shells.length - 1 })
    else if (area < 0) shells.push({ rings: [ring.reverse()], box: boxOf(ring), size: -area })
  }
  const strays: Position[][] = []
  for (const { ring, after } of holes) {
    const box = boxOf(ring)
    let home = shells[after]
    if (!home || !covers(home.box, box) || !contains(home.rings[0], ring)) {
      const holders = shells.filter((shell) => covers(shell.box, box) && contains(shell.rings[0], ring))
      home = holders.sort((a, b) => a.size - b.size)[0]
    }
    if (home) home.rings.push(ring.reverse())
    else strays.push(ring)
  }
  if (strays.length || (!holes.length && shells.length > 1)) {
    const nested = byNesting([...shells.flatMap((shell) => shell.rings), ...strays])
    if (nested) return nested
  }
  return [...shells.map((shell) => shell.rings), ...strays.map((ring) => [ring])]
}
