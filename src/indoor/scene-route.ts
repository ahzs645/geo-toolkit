// SPDX-License-Identifier: Apache-2.0
export type Pixel = [number, number]
type Stop = {
  label: string
  point: Pixel
  radius: number
  caption?: Pixel
}
export type ProjectedRoute = {
  segments: Pixel[][]
  stops: Stop[]
  step: Pixel[]
}

// Reserve lift buttons and A/B markers before placing transfer captions.
// Only the screen label moves. Its leader still ends at the measured stop.
export function placeStops(
  route: ProjectedRoute,
  lifts: Pixel[],
  visible: { left: number; top: number; right: number; bottom: number },
) {
  const placed: Stop[] = []
  const path = { ...route, stops: [] }
  const clear = (u: number, v: number, radius: number) =>
    !placed.some((other) => {
      const [a, b] = other.caption ?? other.point
      return Math.abs(u - a) < radius + other.radius + 3 && Math.abs(v - b) < 26
    }) && !lifts.some(([a, b]) => Math.abs(u - a) < radius + 16 && Math.abs(v - b) < 28)
  for (const stop of [...route.stops].sort((a, b) => a.label.length - b.label.length)) {
    const {
      point: [x, y],
      radius,
    } = stop
    stop.caption = undefined
    if (!clear(x, y, radius)) {
      const gap = radius + 23
      const options: Pixel[] = [
        [x, y - 33],
        [x, y + 33],
        [x - gap, y],
        [x + gap, y],
        [x - gap, y - 33],
        [x + gap, y - 33],
        [x - gap, y + 33],
        [x + gap, y + 33],
      ]
      const space = options.filter(
        ([u, v]) =>
          u - radius >= visible.left &&
          u + radius <= visible.right &&
          v - 12 >= visible.top &&
          v + 12 <= visible.bottom &&
          clear(u, v, radius),
      )
      stop.caption = space.find(([u, v]) => !overlapsRoute(path, u, v, radius)) ?? space[0]
    }
    placed.push(stop)
  }
}

// The line, stops and instruction ring take priority over room captions.
// Test each segment separately, including its white border. The gap between
// two visits to a floor must stay empty, even if the endpoints are nearby.
export function overlapsRoute(route: ProjectedRoute, x: number, y: number, halfWidth: number) {
  for (const { point, radius, caption } of route.stops) {
    const [a, b] = caption ?? point
    if (Math.abs(a - x) < halfWidth + radius + 2 && Math.abs(b - y) < 24) return true
  }
  const cue = route.step[0]
  if (cue && Math.abs(cue[0] - x) < halfWidth + 19 && Math.abs(cue[1] - y) < 29) return true
  // Separating axes of the caption rectangle and the line segment.
  const w = halfWidth + 5,
    h = 15
  for (const points of route.segments) {
    for (let i = 1; i < points.length; i++) {
      const [a, b] = points[i - 1],
        [c, d] = points[i]
      if (Math.max(a, c) < x - w || Math.min(a, c) > x + w || Math.max(b, d) < y - h || Math.min(b, d) > y + h) continue
      const dx = c - a,
        dy = d - b
      if (Math.abs(dx * (y - b) - dy * (x - a)) <= Math.abs(dx) * h + Math.abs(dy) * w) return true
    }
  }
  return false
}
