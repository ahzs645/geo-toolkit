import { given, many, number, one, text, type Cim } from './cim.js'

/** A coordinate system by its number, where it has one, or by its description. `coordinateSystem` takes either. */
export type ProjectCrs = { wkid?: number; wkt?: string }
export type ProjectExtent = { xmin: number; ymin: number; xmax: number; ymax: number; crs?: ProjectCrs }
/** What a map looks at, in the map's coordinate system. */
export type ProjectView = {
  x: number
  y: number
  scale?: number
  /** The camera's heading, in degrees. */
  rotation: number
  /** Only in a scene: how far its camera looks up or down from level, -90 for straight down. */
  pitch?: number
  /** The size of the window it was seen in, in map units, where that is known. */
  width?: number
  height?: number
}
export type ProjectBookmark = {
  name: string
  about?: string
  group?: string
  view?: ProjectView
  extent?: ProjectExtent
}

export function crsOf(cim: Cim | undefined): ProjectCrs | undefined {
  if (!cim) return
  const wkid = number(cim.latestWkid) || number(cim.wkid) || number(cim.uwkid)
  const wkt = text(cim.wkt)
  return wkid || wkt ? given({ wkid, wkt }) : undefined
}
export function extentOf(cim: Cim | undefined): ProjectExtent | undefined {
  const [xmin, ymin, xmax, ymax] = [cim?.xmin, cim?.ymin, cim?.xmax, cim?.ymax].map(number)
  if (xmin === undefined || ymin === undefined || xmax === undefined || ymax === undefined) return
  return given({ xmin, ymin, xmax, ymax, crs: crsOf(one(cim?.spatialReference)) })
}
export function viewOf(cim: Cim | undefined): ProjectView | undefined {
  const [x, y] = [number(cim?.x), number(cim?.y)]
  if (x === undefined || y === undefined) return
  const size = (value: unknown) => [number(value)].find((n) => n !== undefined && n > 0)
  return given({ x, y, scale: size(cim?.scale), rotation: number(cim?.heading) ?? 0, pitch: number(cim?.pitch) || undefined, width: size(cim?.viewportWidth), height: size(cim?.viewportHeight) }) // prettier-ignore
}
export const bookmarksOf = (value: unknown): ProjectBookmark[] =>
  many(value).map((cim, i) =>
    given({
      name: text(cim.name) ?? `Bookmark ${i + 1}`,
      about: text(cim.description),
      group: text(cim.groupName),
      view: viewOf(one(cim.camera)),
      extent: extentOf(one(cim.location)),
    }),
  )
