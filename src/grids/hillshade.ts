export type HillshadeOptions = {
  /** The size of a cell in the unit of the heights. */
  cellX: number
  cellY: number
  /** Where the light comes from, in degrees clockwise from north. */
  azimuth?: number
  /** How high the light is, in degrees above the horizon. */
  altitude?: number
  zFactor?: number
}

/**
 * How brightly each cell of a grid of heights is lit, 0 to 255, by the method of ArcGIS's Hillshade: the slope of the
 * 3 by 3 cells round it. Rows run from the top down and NaN is no data; a missing neighbour, and one past the edge,
 * takes the height of the cell itself, so that the edge is lit too.
 */
export function hillshadeGrid(
  values: ArrayLike<number>,
  width: number,
  height: number,
  options: HillshadeOptions,
): Uint8ClampedArray {
  const { cellX, cellY, azimuth = 315, altitude = 45, zFactor = 1 } = options
  const out = new Uint8ClampedArray(width * height)
  const [zenith, light] = [((90 - altitude) * Math.PI) / 180, (((450 - azimuth) % 360) * Math.PI) / 180]
  const [up, side] = [Math.cos(zenith), Math.sin(zenith)]
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const own = values[row * width + col]
      if (Number.isNaN(own)) continue
      const at = (dy: number, dx: number) => {
        const [r, c] = [row + dy, col + dx]
        const v = r < 0 || c < 0 || r >= height || c >= width ? own : values[r * width + c]
        return Number.isNaN(v) ? own : v
      }
      const [nw, n, ne, w, e, sw, s, se] = [
        at(-1, -1),
        at(-1, 0),
        at(-1, 1),
        at(0, -1),
        at(0, 1),
        at(1, -1),
        at(1, 0),
        at(1, 1),
      ]
      const x = ((ne + 2 * e + se - (nw + 2 * w + sw)) / (8 * cellX)) * zFactor
      const y = ((sw + 2 * s + se - (nw + 2 * n + ne)) / (8 * cellY)) * zFactor
      // cos(slope), and sin(slope) times the cosine between the light and the way the slope faces, without the angles.
      const flat = 1 / Math.sqrt(1 + x * x + y * y)
      out[row * width + col] = Math.floor(255 * flat * (up + side * (y * Math.sin(light) - x * Math.cos(light))) + 0.5)
    }
  return out
}
