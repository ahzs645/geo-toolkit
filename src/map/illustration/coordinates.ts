export type DrawingPoint = [number, number]
export interface DrawingView {
  at: DrawingPoint
  scale: number
  width: number
  height: number
}

/** Flat, north-up sheet. Coordinates increase rightward and downward. */
export function createPlanarCoordinates(
  bounds: readonly [number, number, number, number],
  worldSize = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]),
) {
  const [left, top, right, bottom] = bounds
  if (
    !bounds.every(Number.isFinite) ||
    right <= left ||
    bottom <= top ||
    !Number.isFinite(worldSize) ||
    worldSize < Math.max(right - left, bottom - top)
  )
    throw new RangeError('Use increasing sheet bounds and a finite world size covering the sheet')
  const cx = (left + right) / 2,
    cy = (top + bottom) / 2
  const radians = (2 * Math.PI) / worldSize
  const toLngLat = ([x, y]: DrawingPoint): DrawingPoint => [
    ((x - cx) * 360) / worldSize,
    (Math.atan(Math.sinh((cy - y) * radians)) * 180) / Math.PI,
  ]
  const fromLngLat = (lng: number, lat: number): DrawingPoint => [
    cx + (lng * worldSize) / 360,
    cy - Math.asinh(Math.tan((lat * Math.PI) / 180)) / radians,
  ]
  const zoom = (scale: number) => Math.log2((scale * worldSize) / 512)
  const scale = (zoom: number) => (2 ** zoom * 512) / worldSize
  const screen = (view: DrawingView, [x, y]: DrawingPoint): DrawingPoint => [
    (x - view.at[0]) * view.scale + view.width / 2,
    (y - view.at[1]) * view.scale + view.height / 2,
  ]
  const fromScreen = (view: DrawingView, [x, y]: DrawingPoint): DrawingPoint => [
    (x - view.width / 2) / view.scale + view.at[0],
    (y - view.height / 2) / view.scale + view.at[1],
  ]
  return {
    toLngLat,
    fromLngLat,
    zoom,
    scale,
    screen,
    fromScreen,
    fit(width: number, height: number): DrawingView {
      return { at: [cx, cy], width, height, scale: Math.min(width / (right - left), height / (bottom - top)) }
    },
  }
}
export type PlanarCoordinates = ReturnType<typeof createPlanarCoordinates>
