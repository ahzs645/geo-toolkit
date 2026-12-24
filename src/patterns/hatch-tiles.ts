/**
 * A hatch as Web Mercator map tiles: each tile is that window of the open field, inked only where
 * the areas allow, drawn on the same 4 × 4 sample grid as the strokes so both edges stay
 * antialiased together. Tiles of one recipe meet without a seam, so a map shows more of the same
 * field as it pans; nothing is a repeating image.
 *
 * Where paint goes follows the recipe's rule: `land` (even-odd, so lakes are holes and islands
 * count) intersected with `coverage` (the chosen areas, a union: overlaps are inked once). The
 * field is anchored to the ground at `anchor` and drawn in CSS pixels of each tile's zoom, so its
 * strokes keep their size on screen at whole zooms. Past `fieldZoom` a tile shows that zoom's field
 * enlarged, drawn at the tile's own resolution: the strokes grow with the ground and stay sharp.
 *
 * The edge is `cut` (each sample tested, as an SVG clip path draws it) or `whole`: a stroke is
 * kept or left out whole by its middle point, so the coverage ends on whole strokes, ragged as a
 * hand hatches it, and the land drops the strokes that lie mostly on water. The land still clips
 * what is kept, so no ink falls on water either way. Pure arithmetic; no DOM or network access.
 */
import { composeHatch, coverHatchStrokes, type HatchRgbaImage } from './raster.js'
import type { OrganicHatchStroke } from './organic-hatch.js'
import { recipeFieldStrokes, type OrganicHatchRecipe } from './recipe.js'

/** Rings of `[longitude, latitude]` points. */
export type LngLatRings = readonly (readonly (readonly [number, number])[])[]

export interface HatchTileAreas {
  /** Where paint may go at all: dry land, lakes as holes. Even-odd. */
  land: LngLatRings
  /**
   * The areas chosen for the hatch, each a polygon of rings (even-odd, so it may have holes); the
   * hatch covers their union, so overlaps are inked once. Absent: all of the land.
   */
  coverage?: readonly LngLatRings[]
}

type Edge = { x0: number; y0: number; x1: number; y1: number; minX: number; minY: number; maxY: number }

/**
 * Edges sorted into horizontal bands, so whether a point is inside (even-odd) is decided from the
 * few edges of its band, not every edge of the coastline.
 */
export interface EdgeBands {
  top: number
  height: number
  bands: Edge[][]
}

/** Areas projected once to Web Mercator's unit square (x east, y south), as edges. */
export interface PreparedHatchAreas {
  land: Edge[]
  coverage: { edges: Edge[]; bounds: number[] }[] | null
  bounds: [number, number, number, number]
  /** The land's own box, and the coverage's when there is one, before they are met. */
  landBounds: [number, number, number, number]
  coverageBounds: [number, number, number, number] | null
  /** The land's and each coverage polygon's edges by band, built on the first `whole` tile. */
  index?: { land: EdgeBands; coverage: { bands: EdgeBands; bounds: number[] }[] | null }
}

/** How a hatch ends at the edge of its areas. */
export type HatchEdge = 'cut' | 'whole'

const SAMPLES = 4

/** Longitude and latitude to Web Mercator's unit square. */
export function mercatorUnit(lng: number, lat: number): [number, number] {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat))
  const s = Math.sin((clamped * Math.PI) / 180)
  return [(lng + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)]
}

function edges(rings: LngLatRings, bounds: number[]): Edge[] {
  const out: Edge[] = []
  for (const ring of rings) {
    if (ring.length < 3) continue
    const points = ring.map(([lng, lat]) => mercatorUnit(lng, lat))
    for (let i = 0; i < points.length; i++) {
      const [x0, y0] = points[i]
      const [x1, y1] = points[(i + 1) % points.length]
      bounds[0] = Math.min(bounds[0], x0)
      bounds[1] = Math.min(bounds[1], y0)
      bounds[2] = Math.max(bounds[2], x0)
      bounds[3] = Math.max(bounds[3], y0)
      if (y0 === y1) continue
      out.push({ x0, y0, x1, y1, minX: Math.min(x0, x1), minY: Math.min(y0, y1), maxY: Math.max(y0, y1) })
    }
  }
  return out
}

/** Projects the areas once; tiles are drawn from the result. */
export function prepareHatchAreas(areas: HatchTileAreas): PreparedHatchAreas {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity]
  const land = edges(areas.land, bounds)
  const coverageBounds = [Infinity, Infinity, -Infinity, -Infinity]
  const coverage = areas.coverage
    ? areas.coverage.map((polygon) => {
        const own = [Infinity, Infinity, -Infinity, -Infinity]
        const polygonEdges = edges(polygon, own)
        coverageBounds[0] = Math.min(coverageBounds[0], own[0])
        coverageBounds[1] = Math.min(coverageBounds[1], own[1])
        coverageBounds[2] = Math.max(coverageBounds[2], own[2])
        coverageBounds[3] = Math.max(coverageBounds[3], own[3])
        return { edges: polygonEdges, bounds: own }
      })
    : null
  const box = coverage
    ? [
        Math.max(bounds[0], coverageBounds[0]),
        Math.max(bounds[1], coverageBounds[1]),
        Math.min(bounds[2], coverageBounds[2]),
        Math.min(bounds[3], coverageBounds[3]),
      ]
    : bounds
  return {
    land,
    coverage,
    bounds: box as [number, number, number, number],
    landBounds: bounds as [number, number, number, number],
    coverageBounds: coverage ? (coverageBounds as [number, number, number, number]) : null,
  }
}

function edgeBands(all: Edge[]): EdgeBands {
  let top = Infinity
  let bottom = -Infinity
  for (const e of all) {
    top = Math.min(top, e.minY)
    bottom = Math.max(bottom, e.maxY)
  }
  const count = Math.max(1, Math.min(4096, Math.ceil(all.length / 8)))
  const height = all.length ? Math.max((bottom - top) / count, 1e-12) : 1
  const bands: Edge[][] = Array.from({ length: count }, () => [])
  for (const e of all) {
    const first = Math.max(0, Math.floor((e.minY - top) / height))
    const last = Math.min(count - 1, Math.floor((e.maxY - top) / height))
    for (let b = first; b <= last; b++) bands[b].push(e)
  }
  return { top, height, bands }
}

/** Whether (x, y) is inside the rings, even-odd, by crossings to its left. */
function inside({ top, height, bands }: EdgeBands, x: number, y: number): boolean {
  const band = Math.floor((y - top) / height)
  if (band < 0 || band >= bands.length) return false
  let odd = false
  for (const e of bands[band]) {
    if (y < e.minY || y >= e.maxY || e.minX > x) continue
    if (e.x0 + ((y - e.y0) / (e.y1 - e.y0)) * (e.x1 - e.x0) < x) odd = !odd
  }
  return odd
}

/**
 * Whether a point is inside planar rings, even-odd, in the rings' own units: an artboard's, say.
 * Rings are indexed once by band, so each test reads only the edges of its band.
 */
export function ringsContain(
  rings: readonly (readonly (readonly [number, number])[])[],
): (x: number, y: number) => boolean {
  const all: Edge[] = []
  for (const ring of rings) {
    if (ring.length < 3) continue
    for (let i = 0; i < ring.length; i++) {
      const [x0, y0] = ring[i]
      const [x1, y1] = ring[(i + 1) % ring.length]
      if (y0 === y1) continue
      all.push({ x0, y0, x1, y1, minX: Math.min(x0, x1), minY: Math.min(y0, y1), maxY: Math.max(y0, y1) })
    }
  }
  const bands = edgeBands(all)
  return (x, y) => inside(bands, x, y)
}

function areaIndex(areas: PreparedHatchAreas): NonNullable<PreparedHatchAreas['index']> {
  areas.index ??= {
    land: edgeBands(areas.land),
    coverage: areas.coverage?.map(({ edges, bounds }) => ({ bands: edgeBands(edges), bounds })) ?? null,
  }
  return areas.index
}

/**
 * Even-odd sample mask of rings over a tile, OR-ed into `mask`. `scale` is pixels per unit-square
 * unit and (ox, oy) the tile's top-left in unit-square units.
 */
function areaMask(
  mask: Uint16Array,
  all: Edge[],
  width: number,
  height: number,
  ox: number,
  oy: number,
  scale: number,
): Uint16Array {
  const top = oy
  const bottom = oy + height / scale
  const right = ox + width / scale
  // Parity counts every crossing left of a sample, so edges left of the tile count too.
  const tileEdges = all.filter((e) => e.maxY >= top && e.minY <= bottom && e.minX <= right)
  if (!tileEdges.length) return mask
  const crossings: number[] = []
  for (let sy = 0; sy < height * SAMPLES; sy++) {
    const y = oy + (sy + 0.5) / SAMPLES / scale
    crossings.length = 0
    for (const e of tileEdges) {
      if (y < e.minY || y >= e.maxY) continue
      const t = (y - e.y0) / (e.y1 - e.y0)
      crossings.push(e.x0 + t * (e.x1 - e.x0))
    }
    if (!crossings.length) continue
    crossings.sort((a, b) => a - b)
    // Edges right of the tile are left out; an odd count means the last span runs off its right side.
    if (crossings.length % 2) crossings.push(Infinity)
    const py = Math.floor(sy / SAMPLES)
    const rowBit = (sy % SAMPLES) * SAMPLES
    // Even-odd: inside between the first and second crossing, the third and fourth…
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      // Samples whose centres fall between this crossing and the next.
      const from = Math.max(0, Math.ceil((crossings[k] - ox) * scale * SAMPLES - 0.5))
      const to = Math.min(width * SAMPLES - 1, Math.floor((crossings[k + 1] - ox) * scale * SAMPLES - 0.5))
      for (let sx = from; sx <= to; sx++) mask[py * width + (sx >> 2)] |= 1 << (rowBit + (sx & 3))
    }
  }
  return mask
}

export interface HatchTileOptions {
  /** CSS pixels a side of a map tile (MapLibre's source `tileSize`). Default 512. */
  tileSize?: number
  /** Device pixels per CSS pixel. Default 1. */
  pixelRatio?: number
  /**
   * The zoom whose CSS pixels the field is measured in, when below the tile's: the tile then shows
   * that zoom's field enlarged, drawn at the tile's own resolution, so the strokes grow with the
   * ground and stay sharp. Default: the tile's zoom.
   */
  fieldZoom?: number
  /** `cut` (default): clipped sample by sample. `whole`: kept or left out whole by the middle. */
  edge?: HatchEdge
}

type Point = { x: number; y: number }
/** Where a stroke's middle (its cubic at t = ½) lies: what a `whole` edge keeps or leaves out by. */
export const hatchStrokeMiddle = ({
  start: a,
  c1: b,
  c2: c,
  end: d,
}: {
  start: Point
  c1: Point
  c2: Point
  end: Point
}): Point => ({
  x: (a.x + 3 * b.x + 3 * c.x + d.x) / 8,
  y: (a.y + 3 * b.y + 3 * c.y + d.y) / 8,
})

/**
 * Tile (z, x, y) of the hatch: `recipe` anchored at `anchor` (longitude, latitude), its pattern
 * units CSS pixels at zoom z times `recipe.scale`. Null when the tile holds none of the areas.
 */
export function renderHatchTile(
  areas: PreparedHatchAreas,
  recipe: OrganicHatchRecipe,
  anchor: readonly [number, number],
  z: number,
  x: number,
  y: number,
  { tileSize = 512, pixelRatio = 1, fieldZoom = z, edge = 'cut' }: HatchTileOptions = {},
): HatchRgbaImage | null {
  const tiles = 2 ** z
  const ox = x / tiles
  const oy = y / tiles
  // The field's zoom, never above the tile's; k enlarges it to the tile.
  const k = 2 ** Math.max(0, z - Math.min(z, fieldZoom))
  const fieldWorld = (tiles / k) * tileSize // CSS pixels across the world at the field's zoom
  const s = recipe.scale
  // A whole stroke may reach past the coverage by most of its length; the land still bounds it.
  const reach = edge === 'whole' ? (recipeReach(recipe) * s) / fieldWorld : 0
  const [bx0, by0, bx1, by1] =
    edge === 'whole' && areas.coverageBounds ? landAndCoverageBox(areas, reach) : areas.bounds
  if (ox > bx1 || oy > by1 || ox + 1 / tiles < bx0 || oy + 1 / tiles < by0) return null
  const side = Math.round(tileSize * pixelRatio)
  const scale = tiles * side // device pixels per unit-square unit
  const clip = areaMask(new Uint16Array(side * side), areas.land, side, side, ox, oy, scale)
  if (areas.coverage && edge === 'cut') {
    const chosen = new Uint16Array(side * side)
    const x1 = ox + 1 / tiles
    const y1 = oy + 1 / tiles
    for (const polygon of areas.coverage) {
      const [px0, py0, px1, py1] = polygon.bounds
      if (px0 > x1 || py0 > y1 || px1 < ox || py1 < oy) continue
      areaMask(chosen, polygon.edges, side, side, ox, oy, scale)
    }
    for (let i = 0; i < clip.length; i++) clip[i] &= chosen[i]
  }
  if (!clip.some((bits) => bits !== 0)) return null
  // The field in CSS pixels of its zoom, origin at the anchor.
  const [ax, ay] = mercatorUnit(anchor[0], anchor[1])
  const left = x * (tileSize / k) - ax * fieldWorld
  const top = y * (tileSize / k) - ay * fieldWorld
  let strokes = fieldStrokesForTile(recipe, anchor, tileSize, k, x, y, left, top, fieldWorld, ax, ay)
  if (edge === 'whole') {
    const index = areaIndex(areas)
    // A stroke's middle on the ground, in the unit square: the same answer in every tile it meets.
    strokes = strokes.filter((stroke) => {
      const m = hatchStrokeMiddle(stroke)
      const u = ax + (m.x * s) / fieldWorld
      const v = ay + (m.y * s) / fieldWorld
      if (!inside(index.land, u, v)) return false
      if (!index.coverage) return true
      return index.coverage.some(
        ({ bands, bounds: [px0, py0, px1, py1] }) =>
          u >= px0 && u <= px1 && v >= py0 && v <= py1 && inside(bands, u, v),
      )
    })
  }
  const mask = new Uint16Array(side * side)
  coverHatchStrokes(mask, side, side, strokes, pixelRatio * s * k, -left * k * pixelRatio, -top * k * pixelRatio, false)
  return composeHatch(mask, side, side, recipe.color, recipe.opacity, undefined, clip)
}

/** The patch field's strokes of the last few field-zoom tiles, which their enlarged tiles share. */
const PARENT_STROKES_KEPT = 8
const parentStrokes = new Map<string, OrganicHatchStroke[]>()

/**
 * The field's strokes meeting a tile's window. An enlarged patch tile (k > 1) takes them from the
 * field-zoom tile it lies in, made once and kept: the patch and ridge fields draw the same strokes in any
 * window (`patchHatchStrokes`), and a stroke drawn by a bitwise or does not depend on its order, so
 * the tile is the same picture, while the margin each window reads round itself is paid once for
 * the k × k tiles rather than for each.
 */
function fieldStrokesForTile(
  recipe: OrganicHatchRecipe,
  anchor: readonly [number, number],
  tileSize: number,
  k: number,
  x: number,
  y: number,
  left: number,
  top: number,
  fieldWorld: number,
  ax: number,
  ay: number,
): OrganicHatchStroke[] {
  const s = recipe.scale
  const window = { x: left / s, y: top / s, width: tileSize / k / s, height: tileSize / k / s }
  if (k === 1 || (recipe.style !== 'patch' && recipe.style !== 'ridge'))
    return recipeFieldStrokes(recipe, window, { maxStrokes: Infinity })
  const px = Math.floor(x / k)
  const py = Math.floor(y / k)
  const key = `${JSON.stringify(recipe)}|${anchor[0]},${anchor[1]}|${tileSize}|${fieldWorld}|${px},${py}`
  let parent = parentStrokes.get(key)
  if (parent) {
    parentStrokes.delete(key)
  } else {
    const parentLeft = px * tileSize - ax * fieldWorld
    const parentTop = py * tileSize - ay * fieldWorld
    parent = recipeFieldStrokes(
      recipe,
      { x: parentLeft / s, y: parentTop / s, width: tileSize / s, height: tileSize / s },
      { maxStrokes: Infinity },
    )
    if (parentStrokes.size >= PARENT_STROKES_KEPT) parentStrokes.delete(parentStrokes.keys().next().value!)
  }
  parentStrokes.set(key, parent)
  return parent.filter((stroke) => strokeMeets(stroke, window))
}

/** Whether a stroke's box, widened by half its width, meets a window: the field's own test. */
function strokeMeets(stroke: OrganicHatchStroke, window: { x: number; y: number; width: number; height: number }) {
  const half = stroke.width / 2
  const xs = [stroke.start.x, stroke.c1.x, stroke.c2.x, stroke.end.x]
  const ys = [stroke.start.y, stroke.c1.y, stroke.c2.y, stroke.end.y]
  return (
    Math.max(...xs) + half >= window.x &&
    Math.min(...xs) - half <= window.x + window.width &&
    Math.max(...ys) + half >= window.y &&
    Math.min(...ys) - half <= window.y + window.height
  )
}

/** About how far a stroke reaches from its middle, in pattern units. */
function recipeReach(recipe: OrganicHatchRecipe): number {
  // A ridge's stroke can run through two rows.
  return recipe.bandHeight * (recipe.style === 'ridge' ? 2 : 1) + recipe.strokeWidth
}

/** The land's box met with the coverage's grown by `reach`, for whole strokes. */
function landAndCoverageBox(areas: PreparedHatchAreas, reach: number): [number, number, number, number] {
  const [lx0, ly0, lx1, ly1] = areas.landBounds
  const [cx0, cy0, cx1, cy1] = areas.coverageBounds!
  return [
    Math.max(lx0, cx0 - reach),
    Math.max(ly0, cy0 - reach),
    Math.min(lx1, cx1 + reach),
    Math.min(ly1, cy1 + reach),
  ]
}
