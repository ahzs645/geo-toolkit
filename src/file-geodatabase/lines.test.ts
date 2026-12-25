import type { Position } from 'geojson'
import { describe, expect, it } from 'vitest'
import { lineFiles, moveToLines } from './lines'

const vertices = (count: number): Position[] => Array.from({ length: count }, (_, i) => [i + 0.25, -i / 3])
const bytes = async (file: File) => new Uint8Array(await file.arrayBuffer())

describe('vertices as the lines of a shapefile', () => {
  it('come back in order and to the bit, one left over included', async () => {
    for (const count of [1, 2, 20_000, 20_001, 45_000]) {
      const [shapes, index] = lineFiles(vertices(count))
      const lines = Math.ceil(count / 20_000)
      expect(index.size).toBe(100 + lines * 8)
      const moved: Position[] = vertices(count).map(() => [0, 0])
      expect(moveToLines(moved, await bytes(shapes))).toBe(true)
      expect(moved).toEqual(vertices(count))
    }
  })

  it('are turned down when a line was cut, left out or could not be placed', async () => {
    const [shapes] = lineFiles(vertices(45_000))
    const whole = await bytes(shapes)
    expect(moveToLines(vertices(65_000), whole)).toBe(false)
    expect(moveToLines(vertices(45_001), whole)).toBe(false)
    const cut = whole.slice()
    new DataView(cut.buffer).setInt32(100 + 44, 2, true)
    expect(moveToLines(vertices(45_000), cut)).toBe(false)
    const lost = whole.slice()
    new DataView(lost.buffer).setFloat64(100 + 56, Infinity, true)
    expect(moveToLines(vertices(45_000), lost)).toBe(false)
  })
})
