/** Local metres, Y up. Cover samples are separate from inventoried peaks. */
export interface VegetationPoint {
  x: number
  z: number
  height: number
  area?: number
}
export interface VegetationInstance extends VegetationPoint {
  y: number
  width: number
  variant: number
  shaded: boolean
}
export interface VegetationOptions {
  variants: number
  random: () => number
  terrain: (x: number, z: number) => number
  inShadow: (x: number, z: number, top: number) => boolean
  coverWidth: () => number
}

/** Prepare in survey order before any camera-specific sort or filtering.
 * Each centre, extent and sprite is shared by offline and interactive renderers. */
export function vegetationInstances(
  peaks: readonly VegetationPoint[],
  cover: readonly VegetationPoint[],
  options: VegetationOptions,
) {
  if (!Number.isInteger(options.variants) || options.variants < 1) throw new RangeError('Missing vegetation variants')
  function place({ x, z, height, area }: VegetationPoint, width: number): VegetationInstance {
    const y = options.terrain(x, z)
    if (![x, y, z, height, width].every(Number.isFinite) || width <= 0 || height <= 0)
      throw new RangeError('Invalid vegetation measurement')
    return {
      x,
      y,
      z,
      height,
      area,
      width,
      variant: Math.floor(options.random() * options.variants),
      shaded: options.inShadow(x, z, y + height),
    }
  }
  return {
    peaks: peaks.map((p) => place(p, 2 * Math.sqrt((p.area ?? 0) / Math.PI))),
    cover: cover.map((p) => place(p, options.coverWidth())),
  }
}
