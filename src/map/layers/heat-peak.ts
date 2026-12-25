export type HeatPoint = { x: number; y: number; weight?: number }

/** What MapLibre's kernel adds at a point's own place for a weight and an intensity of 1. */
const TOP = 0.3989422804014327

/**
 * The highest density a heat map of these points reaches, in screen pixels: MapLibre's Gaussian kernel summed at the
 * places where points lie, which is where it peaks. A layer whose intensity is `1 / heatPeak(points, radius)` shows
 * its densest spot in the last colour of its ramp. Points within a sixth of the radius of each other count as one
 * place, so tens of thousands take a few milliseconds.
 */
export function heatPeak(points: readonly HeatPoint[], radius: number): number {
  const cell = radius / 6
  const places = new Map<string, { col: number; row: number; x: number; y: number; weight: number }>()
  for (const { x, y, weight = 1 } of points) {
    if (!(weight > 0)) continue
    const col = Math.floor(x / cell)
    const row = Math.floor(y / cell)
    const key = `${col},${row}`
    const place = places.get(key)
    if (!place) places.set(key, { col, row, x, y, weight })
    else {
      const total = place.weight + weight
      place.x += ((x - place.x) * weight) / total
      place.y += ((y - place.y) * weight) / total
      place.weight = total
    }
  }
  let peak = 0
  for (const at of places.values()) {
    let sum = 0
    for (let col = at.col - 7; col <= at.col + 7; col++)
      for (let row = at.row - 7; row <= at.row + 7; row++) {
        const other = places.get(`${col},${row}`)
        if (!other) continue
        const away = ((other.x - at.x) ** 2 + (other.y - at.y) ** 2) / radius ** 2
        sum += other.weight * Math.exp(-4.5 * away)
      }
    if (sum > peak) peak = sum
  }
  return peak * TOP
}
