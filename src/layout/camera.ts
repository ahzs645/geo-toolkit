import type { Point, Ring } from './marks.js'

/** What a web map shows: its middle, and its zoom with a world of 512 pixels at zoom 0. */
export interface PageCamera {
  lng: number
  lat: number
  zoom: number
}
interface Size {
  width: number
  height: number
}
/** A map at the size of its frame on paper shows 96 pixels for an inch, so that its zoom has a scale. */
const pointsPerPixel = 72 / 96
const metresAcross = 2 * Math.PI * 6378137
const radians = Math.PI / 180
const mercator = (lat: number) => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * radians) / 2)) / (2 * Math.PI)
const latitude = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / radians
/** The scale of a camera, as the number after "1:". */
export const cameraScale = ({ lat, zoom }: Pick<PageCamera, 'lat' | 'zoom'>) =>
  ((metresAcross / 512) * Math.cos(lat * radians) * 96) / 0.0254 / 2 ** zoom
export const zoomAtScale = (scale: number, lat: number) => Math.log2(cameraScale({ lat, zoom: 0 }) / scale)

/** Goes between longitude and latitude, and points from the top left corner of a map frame. */
export function frameView({ lng, lat, zoom }: PageCamera, { width, height }: Size) {
  const world = 512 * 2 ** zoom * pointsPerPixel
  const middle = [(lng + 180) / 360, mercator(lat)]
  return {
    toPage: ([x, y]: Point): Point => [
      ((x + 180) / 360 - middle[0]) * world + width / 2,
      (mercator(y) - middle[1]) * world + height / 2,
    ],
    /** The longitude goes on past 180 where the frame does. */
    toLngLat: ([x, y]: Point): Point => [
      ((x - width / 2) / world + middle[0]) * 360 - 180,
      latitude((y - height / 2) / world + middle[1]),
    ],
  }
}
/** The camera that shows bounds, as [west, south, east, north], in a frame at a scale or as large as they fit. */
export function cameraOnBounds([w, s, e, n]: readonly number[], frame: Size, scale?: number): PageCamera {
  const [top, bottom] = [mercator(n), mercator(s)]
  const lat = latitude((top + bottom) / 2)
  const fits = (points: number, share: number) => Math.log2(points / pointsPerPixel / 512 / Math.max(1e-12, share))
  const zoom = scale ? zoomAtScale(scale, lat) : Math.min(fits(frame.width, (e - w) / 360), fits(frame.height, bottom - top)) // prettier-ignore
  return { lng: (w + e) / 2, lat, zoom }
}

export type FrameShape = 'rectangle' | 'ellipse'
/** The outline of a map frame, clockwise from its top left corner or its top. */
export function frameRing({ width, height }: Size, shape: FrameShape = 'rectangle'): Ring {
  if (shape === 'rectangle')
    return [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ]
  return Array.from({ length: 96 }, (_, i): Point => {
    const angle = (i / 96) * 2 * Math.PI
    return [(width / 2) * (1 + Math.sin(angle)), (height / 2) * (1 - Math.cos(angle))]
  })
}
/**
 * Where one map frame's extent lies in another: an extent indicator. In web maps, both are Mercator, so its corners
 * say it all.
 */
export function extentInFrame(
  of: { camera: PageCamera; shape?: FrameShape } & Size,
  frame: { camera: PageCamera } & Size,
): Ring {
  const [from, to] = [frameView(of.camera, of), frameView(frame.camera, frame)]
  const around = 360 * Math.round((frame.camera.lng - of.camera.lng) / 360)
  return frameRing(of, of.shape).map((p) => {
    const [lng, lat] = from.toLngLat(p)
    return to.toPage([lng + around, lat])
  })
}
