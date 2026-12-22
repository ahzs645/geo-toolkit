/**
 * Where a map lens is, kept as shares of the map so it survives a turned phone or a resized pane.
 * Plain arithmetic: no DOM, so a native map can place its lens by the same rules.
 */
export const LENS_MIN_DIAMETER = 150
export const LENS_MAX_DIAMETER = 640
/** Room kept between the circle and the edge of the map at its widest. */
const LENS_MARGIN = 16

export interface LensPlace {
  /** The middle of the circle, 0–1 across and down the map. */
  x: number
  y: number
  /** Pixels. */
  diameter: number
}

/** The widest a lens may be on a map this size; never under the least. */
export const lensMaxDiameter = (width: number, height: number): number =>
  Math.max(LENS_MIN_DIAMETER, Math.min(LENS_MAX_DIAMETER, Math.min(width, height) - 2 * LENS_MARGIN))

/**
 * The circle in pixels: kept in size limits, and with its middle on the map, so it can hang over an
 * edge but always be caught. Null before the map has a size. With no place, two thirds of the
 * map's short side, in the middle.
 */
export function placeLens(
  place: LensPlace | null,
  width: number,
  height: number,
): { x: number; y: number; diameter: number } | null {
  if (!(width > 0 && height > 0)) return null
  const most = lensMaxDiameter(width, height)
  const share = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5)
  const wanted = place && Number.isFinite(place.diameter) ? place.diameter : (Math.min(width, height) * 2) / 3
  return {
    x: share(place?.x ?? 0.5) * width,
    y: share(place?.y ?? 0.5) * height,
    diameter: Math.round(Math.min(most, Math.max(LENS_MIN_DIAMETER, wanted))),
  }
}

/** The angle from the middle of a circle to a point, clockwise from up, 0–360. */
export function dialAngle(dx: number, dy: number): number {
  const degrees = (Math.atan2(dx, -dy) * 180) / Math.PI
  return (degrees + 360) % 360
}
