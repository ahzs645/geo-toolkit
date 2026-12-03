import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PATCH_HATCH,
  PATCH_HATCH_DEFAULT_JOIN,
  ORGANIC_HATCH_PRESETS,
  organicHatchChunk,
  organicHatchRecipe,
  organicHatchStrokePath,
  organicHatchTile,
  parseOrganicHatchRecipe,
  hatchStrokeMiddle,
  organicHatchSvgGroup,
  patchHatchStrokes,
  patchHatchSvgGroup,
  patchHatchTileStrokes,
  readPatchHatchOptions,
  recipeStrokes,
  ringsContain,
  type OrganicHatchStroke,
} from './index.js'

const key = (stroke: OrganicHatchStroke) => `${organicHatchStrokePath(stroke)}|${stroke.width.toFixed(6)}`
const percentile = (values: number[], p: number) =>
  [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * p)]

describe('patch hatch field', () => {
  it('draws the same strokes in neighbouring windows, anywhere', () => {
    for (const origin of [0, 1_000_000]) {
      const whole = patchHatchStrokes({ x: origin + 100, y: 40, width: 240, height: 160 }).strokes
      const left = patchHatchStrokes({ x: origin + 100, y: 40, width: 120, height: 160 }).strokes
      const right = patchHatchStrokes({ x: origin + 220, y: 40, width: 120, height: 160 }).strokes
      expect(new Set(whole.map(key))).toEqual(new Set([...left, ...right].map(key)))
    }
  })

  it('keeps the texture fitted to page 8', () => {
    // The fit was made on rendered images, with the structure-tensor lean that `measure` scripts
    // report (median 6.5°, 90th percentile 26°, as page 8); these are the same strokes' own
    // geometry, which reads steeper because it is not smoothed. They guard the fit, not set it.
    const { strokes } = patchHatchStrokes({ x: 0, y: 0, width: 600, height: 420 })
    expect(strokes.length).toBeGreaterThan(7_500)
    expect(strokes.length).toBeLessThan(9_500)
    const lengths = strokes.map((s) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y))
    expect(percentile(lengths, 0.5)).toBeGreaterThan(5.5)
    expect(percentile(lengths, 0.5)).toBeLessThan(8.5)
    const leans = strokes.map((s) => Math.abs((Math.atan2(s.end.x - s.start.x, s.end.y - s.start.y) * 180) / Math.PI))
    expect(percentile(leans, 0.5)).toBeGreaterThan(8)
    expect(percentile(leans, 0.5)).toBeLessThan(16)
    expect(percentile(leans, 0.9)).toBeGreaterThan(26)
    expect(percentile(leans, 0.9)).toBeLessThan(42)
  })

  it('clamps loose options to its limits', () => {
    expect(readPatchHatchOptions({ patchSize: 5, lean: 99, seed: 2.9 })).toEqual({
      ...DEFAULT_PATCH_HATCH,
      join: PATCH_HATCH_DEFAULT_JOIN,
      patchSize: 20,
      lean: 60,
      seed: 2,
    })
  })

  it('makes a tile that wraps its patch lattice', () => {
    const tile = patchHatchTileStrokes({}, { columns: 2, rows: 2 })
    expect(tile.width).toBe(2 * DEFAULT_PATCH_HATCH.patchSize)
    expect(tile.height).toBe(DEFAULT_PATCH_HATCH.patchSize)
    expect(tile.strokes.length).toBeGreaterThan(1_000)
  })
})

describe('patch hatch recipes', () => {
  it('are version 2 and round-trip; version 1 cannot name a style', () => {
    const recipe = ORGANIC_HATCH_PRESETS['page-8-reference'].recipe
    expect(recipe).toMatchObject({ version: 2, style: 'patch', patch: { patchSize: 300 } })
    expect(parseOrganicHatchRecipe(JSON.parse(JSON.stringify(recipe)))).toEqual(recipe)
    expect(() => parseOrganicHatchRecipe({ ...recipe, version: 1 })).toThrow(/needs version 2/)
    expect(() => parseOrganicHatchRecipe({ ...recipe, patch: undefined })).toThrow(/patch settings/)
    expect(() => parseOrganicHatchRecipe({ ...recipe, style: 'dots' })).toThrow(/unknown style/)
    expect(() => parseOrganicHatchRecipe({ ...recipe, patch: { ...recipe.patch, lean: 90 } })).toThrow(/lean/)
    const contour = organicHatchRecipe({ style: 'contour' })
    expect(contour).not.toHaveProperty('style')
    expect(contour.version).toBe(1)
    expect(parseOrganicHatchRecipe({ ...contour, version: 2, style: 'contour' })).toMatchObject({
      version: 2,
      style: 'contour',
    })
  })

  it('draws patch strokes at the recipe origin and scale', () => {
    const recipe = organicHatchRecipe({ style: 'patch', origin: [50, 20], scale: 0.5 })
    const placed = recipeStrokes(recipe, { x: 50, y: 20, width: 100, height: 60 })
    const plain = patchHatchStrokes({ x: 0, y: 0, width: 200, height: 120 }).strokes
    expect(placed.length).toBe(plain.length)
    expect(placed[3].start.x).toBeCloseTo(50 + plain[3].start.x * 0.5, 9)
  })

  it('rasterises seamless chunks and a repeating tile', () => {
    const recipe = organicHatchRecipe({ style: 'patch', scale: 0.5 })
    const options = { pixelsPerUnit: 2 }
    const whole = organicHatchChunk(recipe, { x: 0, y: 0, width: 80, height: 40 }, options)
    const left = organicHatchChunk(recipe, { x: 0, y: 0, width: 40, height: 40 }, options)
    for (let y = 0; y < whole.height; y++)
      expect(Array.from(left.data.subarray(y * left.width * 4, (y + 1) * left.width * 4))).toEqual(
        Array.from(whole.data.subarray(y * whole.width * 4, (y * whole.width + left.width) * 4)),
      )
    const tile = organicHatchTile(recipe, { pixelsPerUnit: 1, targetPx: 300 })
    expect(tile.width).toBe(tile.height * 2)
    expect(tile.width % 2).toBe(0)
  })
})

describe('keeping strokes whole by their middles', () => {
  it('tests points against rings even-odd, holes included', () => {
    const square = (x0: number, y0: number, size: number) =>
      [
        [x0, y0],
        [x0 + size, y0],
        [x0 + size, y0 + size],
        [x0, y0 + size],
      ] as [number, number][]
    const inside = ringsContain([square(0, 0, 100), square(40, 40, 20)])
    expect(inside(10, 10)).toBe(true)
    expect(inside(50, 50)).toBe(false)
    expect(inside(150, 50)).toBe(false)
    expect(inside(99.9, 0.1)).toBe(true)
  })

  it('filters an SVG field by a kept test and leaves it as it was without one', () => {
    for (const build of [patchHatchSvgGroup, organicHatchSvgGroup] as const) {
      const plain = build(300, 200, { seed: 4 })
      expect(build(300, 200, { seed: 4 }, {})).toBe(plain)
      expect(build(300, 200, { seed: 4 }, { keep: () => true })).toBe(plain)
      const left = build(300, 200, { seed: 4 }, { keep: (stroke) => hatchStrokeMiddle(stroke).x < 150 })
      const count = (svg: string) => Number(/data-stroke-count="(\d+)"/.exec(svg)![1])
      expect(count(left)).toBeGreaterThan(count(plain) * 0.4)
      expect(count(left)).toBeLessThan(count(plain) * 0.6)
      // Every path kept is one the field drew, whole.
      const paths = new Set(plain.match(/<path [^>]+>/g))
      expect(left.match(/<path [^>]+>/g)!.every((path) => paths.has(path))).toBe(true)
    }
  })
})

describe('joining strokes across patch seams', () => {
  const box = { x: 0, y: 0, width: 700, height: 420 }

  it('joins across seams unless told not to', () => {
    expect(readPatchHatchOptions({}).join).toBe(PATCH_HATCH_DEFAULT_JOIN)
    expect(readPatchHatchOptions({ join: 0 }).join).toBe(0)
    expect(readPatchHatchOptions({ join: 9 }).join).toBe(4)
    expect(patchHatchStrokes(box).strokes.map(key)).toEqual(
      patchHatchStrokes(box, { join: PATCH_HATCH_DEFAULT_JOIN }).strokes.map(key),
    )
  })

  it('joins cut pieces into fewer, longer lines', () => {
    const cut = patchHatchStrokes(box, { join: 0 }).strokes
    const joined = patchHatchStrokes(box).strokes
    expect(joined.length).toBeLessThan(cut.length)
    const cutKeys = new Set(cut.map(key))
    const added = joined.filter((stroke) => !cutKeys.has(key(stroke)))
    expect(added.length).toBeGreaterThan(50)
    // A joined line is no longer than 1.2 bands; one connected at touching ends, two strokes.
    for (const stroke of added)
      expect(Math.hypot(stroke.end.x - stroke.start.x, stroke.end.y - stroke.start.y)).toBeLessThanOrEqual(
        2.4 * DEFAULT_PATCH_HATCH.bandHeight,
      )
  })

  it('draws strokes whose ends touch as one curve, and lets no two cross at their middles', () => {
    for (const join of [0, PATCH_HATCH_DEFAULT_JOIN]) {
      const strokes = patchHatchStrokes({ x: 0, y: 0, width: 400, height: 300 }, { join }).strokes
      const sample = (stroke: OrganicHatchStroke, from: number, to: number) =>
        Array.from({ length: 9 }, (_, k) => cubic(stroke, from + ((to - from) * k) / 8))
      const ends = strokes.map((stroke) => [stroke.start, stroke.end])
      const middles = strokes.map((stroke) => sample(stroke, 0.3, 0.7))
      const near = nearPairs(strokes, 1.3 * DEFAULT_PATCH_HATCH.bandHeight)
      let touchingEnds = 0
      let crossingMiddles = 0
      for (const [a, b] of near) {
        const contact = (strokes[a].width + strokes[b].width) / 2
        const closest = (p: Point[], q: Point[]) =>
          Math.min(...p.flatMap((u) => q.map((v) => Math.hypot(u.x - v.x, u.y - v.y))))
        if (closest(ends[a], ends[b]) < contact) touchingEnds++
        if (closest(middles[a], middles[b]) < contact) crossingMiddles++
      }
      // A stroke that touches two others at one end joins only the nearer: a few are left.
      expect(touchingEnds).toBeLessThan(strokes.length / 1000)
      expect(crossingMiddles).toBeLessThan(strokes.length / 1000)
      // The arches and cups are there: lines whose ends lie close beside each other.
      const arches = strokes.filter(
        (stroke) => Math.hypot(stroke.end.x - stroke.start.x, stroke.end.y - stroke.start.y) < 6,
      )
      expect(arches.length).toBeGreaterThan(5)
    }
  }, 30_000)

  it('draws the same joins in any window, anywhere', () => {
    for (const [x, width] of [
      [0, 200],
      [137, 91],
      [1_000_000, 150],
    ]) {
      const larger = new Set(
        patchHatchStrokes({ x: x - 100, y: -50, width: width + 300, height: 400 }, { join: 1.5 }).strokes.map(key),
      )
      const strokes = patchHatchStrokes({ x, y: 0, width, height: 300 }, { join: 1.5 }).strokes
      expect(strokes.length).toBeGreaterThan(100)
      expect(strokes.filter((stroke) => !larger.has(key(stroke)))).toEqual([])
    }
  })

  it('keeps a join in its recipe only when it is named', () => {
    const plain = organicHatchRecipe({ style: 'patch' })
    expect(plain.patch).not.toHaveProperty('join')
    expect(plain).not.toHaveProperty('join')
    expect(parseOrganicHatchRecipe(JSON.parse(JSON.stringify(plain))).patch).not.toHaveProperty('join')
    for (const join of [0, 1.5]) {
      const recipe = organicHatchRecipe({ style: 'patch', patch: { join } })
      expect(parseOrganicHatchRecipe(JSON.parse(JSON.stringify(recipe))).patch?.join).toBe(join)
    }
  })
})

type Point = { x: number; y: number }
function cubic(stroke: OrganicHatchStroke, t: number): Point {
  const u = 1 - t
  const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return {
    x: a * stroke.start.x + b * stroke.c1.x + c * stroke.c2.x + d * stroke.end.x,
    y: a * stroke.start.y + b * stroke.c1.y + c * stroke.c2.y + d * stroke.end.y,
  }
}
/** Pairs of strokes whose middles lie within `distance`, each pair once. */
function nearPairs(strokes: OrganicHatchStroke[], distance: number): [number, number][] {
  const grid = new Map<string, number[]>()
  const cell = (p: Point) => [Math.floor(p.x / distance), Math.floor(p.y / distance)]
  strokes.forEach((stroke, index) => {
    const [cx, cy] = cell(cubic(stroke, 0.5))
    const k = `${cx},${cy}`
    const list = grid.get(k)
    if (list) list.push(index)
    else grid.set(k, [index])
  })
  const pairs: [number, number][] = []
  strokes.forEach((stroke, a) => {
    const [cx, cy] = cell(cubic(stroke, 0.5))
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const b of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (b > a) pairs.push([a, b])
  })
  return pairs
}
