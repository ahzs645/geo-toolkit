import { Delaunay } from 'd3'

interface Centre {
  id: number
  x: number
  y: number
  n: number
  coincident?: number[]
}

/**
 * Assign a reusable palette slot to each observed category. Delaunay neighbours in planar XY
 * get different slots where possible. The result is for display only, never a relabelling.
 * Supply the full coordinate set to keep colours stable as the display is filtered.
 * Negative labels and missing categories are unassigned. Category zero is valid.
 */
export function spatialCategorySlots(
  positions: ArrayLike<number>,
  categories: ArrayLike<number>,
  slots: number,
  stride: 2 | 3 = 3,
): ReadonlyMap<number, number> {
  if ((stride !== 2 && stride !== 3) || positions.length !== categories.length * stride)
    throw new Error('Expected matching XY or XYZ positions and category labels.')
  if (!Number.isInteger(slots) || slots < 1 || slots > 256) throw new Error('Choose between 1 and 256 palette slots.')
  const byId = new Map<number, Centre>()
  for (let i = 0; i < categories.length; i++) {
    const id = categories[i]
    if (id < 0 || !Number.isSafeInteger(id)) continue
    const x = positions[i * stride],
      y = positions[i * stride + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const centre = byId.get(id)
    if (!centre) byId.set(id, { id, x, y, n: 1 })
    else {
      centre.n++
      centre.x += (x - centre.x) / centre.n
      centre.y += (y - centre.y) / centre.n
    }
  }
  // A triangulation cannot represent several labels at the same coordinate. Group those
  // sites first, then reserve distinct colours at a site until the palette is exhausted.
  const sites: Centre[] = []
  for (const centre of Array.from(byId.values()).sort((a, b) => a.x - b.x || a.y - b.y || a.id - b.id)) {
    const prior = sites[sites.length - 1]
    if (prior && centre.x === prior.x && centre.y === prior.y) {
      prior.coincident ??= []
      prior.coincident.push(centre.id)
    } else sites.push(centre)
  }
  const result = new Map<number, number>()
  if (!sites.length) return result
  const graph =
    sites.length > 1
      ? Delaunay.from(
          sites,
          (c) => c.x,
          (c) => c.y,
        )
      : null
  const degree = new Uint32Array(sites.length)
  if (graph) for (let i = 0; i < sites.length; i++) for (const other of graph.neighbors(i)) if (other >= 0) degree[i]++
  const order = Array.from(sites.keys()).sort((a, b) => degree[b] - degree[a] || sites[a].id - sites[b].id)
  const usage = new Uint32Array(slots),
    occupied = new Uint32Array(slots)
  const mark = (id: number) => {
    const slot = result.get(id)
    if (slot !== undefined) occupied[slot]++
  }
  for (const index of order) {
    occupied.fill(0)
    if (graph)
      for (const j of graph.neighbors(index)) {
        const other = sites[j]
        if (!other || !result.has(other.id)) continue
        mark(other.id)
        // A coincident group cycles through the palette. Bound work at a high-degree site.
        if (other.coincident)
          for (let i = 0; i < Math.min(slots - 1, other.coincident.length); i++) mark(other.coincident[i])
      }
    const assign = (id: number) => {
      let best = 0
      for (let k = 1; k < slots; k++)
        if (occupied[k] < occupied[best] || (occupied[k] === occupied[best] && usage[k] < usage[best])) best = k
      result.set(id, best)
      usage[best]++
      occupied[best] += degree[index] + 1
    }
    assign(sites[index].id)
    sites[index].coincident?.forEach(assign)
  }
  return result
}
