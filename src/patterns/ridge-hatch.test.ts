import { describe, expect, it } from 'vitest'
import {
  ORGANIC_HATCH_PRESETS,
  organicHatchRecipe,
  organicHatchTile,
  parseOrganicHatchRecipe,
  recipeStrokes,
  ridgeHatchStrokes,
  ridgeHatchSvgGroup,
  type OrganicHatchStroke,
} from './index.js'

const percentile = (values: number[], p: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]
const leanOf = ({ start, end }: OrganicHatchStroke) => (Math.atan2(start.x - end.x, end.y - start.y) * 180) / Math.PI
const lengthOf = ({ start, end }: OrganicHatchStroke) => Math.hypot(end.x - start.x, end.y - start.y)
const key = ({ start, end, width }: OrganicHatchStroke) =>
  [start.x, start.y, end.x, end.y, width].map((v) => v.toFixed(4)).join()

describe('ridge hatch', () => {
  it('draws in any window the strokes a larger one draws there', () => {
    const large = new Set(ridgeHatchStrokes({ x: -300, y: 200, width: 500, height: 400 }).strokes.map(key))
    const small = ridgeHatchStrokes({ x: -120, y: 330, width: 130, height: 90 }).strokes
    expect(small.length).toBeGreaterThan(200)
    for (const stroke of small) expect(large.has(key(stroke))).toBe(true)
  })

  it('has the measure of page 8: a third inked, strokes that lean a little right and vary, uneven rows', () => {
    // Page 8, by measure-hatch.py: coverage 0.32–0.33, lean p50 6–6.7° and p90 25–28° from upright.
    const all = [8, 31, 77].flatMap(
      (seed) => ridgeHatchStrokes({ x: 0, y: 0, width: 600, height: 400 }, { seed }).strokes,
    )
    const ink = all.reduce((sum, stroke) => sum + (lengthOf(stroke) + stroke.width) * stroke.width, 0)
    expect(ink / (3 * 600 * 400)).toBeGreaterThan(0.3)
    expect(ink / (3 * 600 * 400)).toBeLessThan(0.44)
    const lean = all.map(leanOf)
    expect(lean.reduce((sum, v) => sum + v, 0) / lean.length).toBeGreaterThan(3)
    expect(percentile(lean.map(Math.abs), 0.5)).toBeLessThan(11)
    expect(percentile(lean.map(Math.abs), 0.9)).toBeGreaterThan(18)
    // Rows swell and pinch, which even bands do not: a tenth of the strokes are twice a tenth's length.
    const lengths = all.map(lengthOf)
    expect(percentile(lengths, 0.9) / percentile(lengths, 0.1)).toBeGreaterThan(2.2)
  })

  it('turns neighbouring strokes together, as far from the origin as a map tile is', () => {
    for (const x of [0, 2_000_000]) {
      const { strokes } = ridgeHatchStrokes({ x, y: 40_000, width: 500, height: 300 })
      const turns: number[] = []
      for (let i = 1; i < strokes.length; i++) {
        const [a, b] = [strokes[i - 1], strokes[i]]
        if (b.start.x > a.start.x && b.start.x - a.start.x < 6 && Math.abs(b.start.y - a.start.y) < 3)
          turns.push(Math.abs(leanOf(b) - leanOf(a)))
      }
      expect(turns.length).toBeGreaterThan(1500)
      expect(percentile(turns, 0.95)).toBeLessThan(9)
    }
  })

  it('leaves no ground bare where rows pinch or a line breaks', () => {
    const [width, height] = [400, 300]
    const { strokes } = ridgeHatchStrokes({ x: 0, y: 0, width, height })
    const cells = new Set<string>()
    for (const { start, end } of strokes)
      for (let t = 0; t <= 1; t += 0.05)
        cells.add(
          `${Math.floor((start.x + (end.x - start.x) * t) / 8)}/${Math.floor((start.y + (end.y - start.y) * t) / 8)}`,
        )
    let bare = 0
    for (let i = 0; i < width / 8; i++)
      for (let j = 0; j < Math.floor(height / 8); j++) if (!cells.has(`${i}/${j}`)) bare++
    expect(bare).toBeLessThanOrEqual(4)
  })

  it('ends its strokes at the lines on steep slopes too, so none runs over another', () => {
    const at = ({ start, end }: OrganicHatchStroke, t: number) => [
      start.x + (end.x - start.x) * t,
      start.y + (end.y - start.y) * t,
    ]
    let over = 0
    let all = 0
    for (const seed of [8, 77, 5]) {
      const { strokes } = ridgeHatchStrokes({ x: 0, y: 0, width: 700, height: 500 }, { seed })
      all += strokes.length
      const cells = new Map<string, number[][]>()
      strokes.forEach((stroke, index) => {
        for (let t = 0; t <= 1; t += 0.05) {
          const [x, y] = at(stroke, t)
          const key = `${Math.floor(x / 3)}/${Math.floor(y / 3)}`
          cells.set(key, [...(cells.get(key) ?? []), [x, y, index]])
        }
      })
      strokes.forEach((stroke, index) => {
        const touching = [0, 0.05, 0.1, 0.9, 0.95, 1].some((t) => {
          const [x, y] = at(stroke, t)
          for (let i = -1; i <= 1; i++)
            for (let j = -1; j <= 1; j++)
              for (const [a, b, other] of cells.get(`${Math.floor(x / 3) + i}/${Math.floor(y / 3) + j}`) ?? [])
                if (other !== index && Math.hypot(a - x, b - y) < 0.6) return true
          return false
        })
        if (touching) over++
      })
    }
    expect(over / all).toBeLessThan(0.0025)
  })

  it('is a recipe of its own version, which an older reader refuses', () => {
    const { recipe } = ORGANIC_HATCH_PRESETS['page-8-ridges']
    expect(recipe).toMatchObject({ version: 3, style: 'ridge' })
    expect(recipe.patch).toBeUndefined()
    const read = parseOrganicHatchRecipe(JSON.parse(JSON.stringify(recipe)))
    expect(read).toEqual(recipe)
    expect(recipeStrokes(read, { x: 0, y: 0, width: 60, height: 60 })).toEqual(
      ridgeHatchStrokes({ x: 0, y: 0, width: 60, height: 60 }).strokes,
    )
    expect(() => parseOrganicHatchRecipe({ ...recipe, version: 2 })).toThrow(/unknown style/)
    expect(() => parseOrganicHatchRecipe({ ...recipe, style: 'patch' })).toThrow(/unknown style/)
    expect(() => parseOrganicHatchRecipe({ ...recipe, bandHeight: 90 })).toThrow(/bandHeight/)
    expect(() => organicHatchTile(organicHatchRecipe({ style: 'ridge' }), { pixelsPerUnit: 1 })).toThrow(
      /never repeats/,
    )
  })

  it('writes the field as an SVG group', () => {
    const svg = ridgeHatchSvgGroup(80, 60, { seed: 4 })
    expect(svg).toContain('data-generator="ridge-hatch-v1"')
    expect(svg.match(/<path/g)!.length).toBe(
      ridgeHatchStrokes({ x: 0, y: 0, width: 80, height: 60 }, { seed: 4 }).strokes.length,
    )
    expect(ridgeHatchSvgGroup(0, 60)).toContain('data-stroke-count="0"')
  })
})
