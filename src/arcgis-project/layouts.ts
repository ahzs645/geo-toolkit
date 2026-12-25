import { flag, given, many, number, one, text, type Cim } from './cim.js'
import type { ProjectColor } from './colors.js'
import { fontOf, type ProjectFont } from './labels.js'
import { addressOf } from './layers.js'
import { crsOf, viewOf, type ProjectView } from './places.js'
import { boxOf, frameShapeOf, pointOf, shapeOf, type FrameShape } from './shapes.js'
import { plainLook, symbolOf } from './symbols.js'

/** A frame's border, background, or the look of a shape. */
export type FrameLook = { fill?: ProjectColor; line?: { color: ProjectColor; width: number } }
type Placed = {
  name: string
  visible: boolean
  /** In points from the page's upper left corner. A text at a point has no size: `anchor` says what lies there. */
  box: { x: number; y: number; width: number; height: number }
  /** Degrees, anticlockwise. */
  rotation: number
}
export type LayoutElement = Placed &
  (
    | { kind: 'map'; map: string; view?: ProjectView; frame: FrameLook; shape: FrameShape }
    | { kind: 'legend'; of?: string; title?: string; font: ProjectFont; items: { layer: string; visible: boolean; showName: boolean; showHeading: boolean }[]; frame: FrameLook } // prettier-ignore
    | { kind: 'scaleBar'; of?: string; type: string; units?: number; unitLabel?: string; division: number; divisions: number; subdivisions: number; barHeight: number; font: ProjectFont } // prettier-ignore
    | { kind: 'northArrow'; of?: string; character?: { font: string; index: number }; color?: ProjectColor }
    | { kind: 'text'; text: string; font: ProjectFont; align: 'left' | 'center' | 'right'; anchor?: 'top' | 'middle' | 'bottom'; frame: FrameLook } // prettier-ignore
    | { kind: 'picture'; url?: string; frame: FrameLook }
    | { kind: 'shape'; shape: FrameShape; look: FrameLook }
    /** One that is not described, by its CIM type. */
    | { kind: 'other'; type: string }
  )
export type ProjectLayout = {
  id: string
  name: string
  /** In points. */
  page: { width: number; height: number; units: 'in' | 'cm' | 'mm' | 'pt' }
  /** Lines to place elements by, in points from the left (`x`) or from the top (`y`). */
  guides: { axis: 'x' | 'y'; at: number }[]
  /** From the lowest to the one on top. The elements of a group stand on their own. */
  elements: LayoutElement[]
}

const units: Record<number, [name: ProjectLayout['page']['units'], points: number]> = {
  109008: ['in', 72],
  9002: ['in', 864],
  1033: ['cm', 72 / 2.54],
  1025: ['mm', 72 / 25.4],
  109016: ['pt', 1],
}
const lookOf = (symbol: Cim | undefined, borders?: Cim): FrameLook => {
  const own = symbolOf(symbol)
  const border = symbolOf(borders)
  const [look, edge] = [own && plainLook(own), border && plainLook(border)]
  const line = edge?.line ? edge : look
  return given<FrameLook>({ fill: look?.fill, line: line?.line && line.width > 0 ? { color: line.line, width: line.width } : undefined }) // prettier-ignore
}

export function layoutOf(id: string, cim: Cim): ProjectLayout {
  const page = one(cim.page) ?? {}
  const unit = crsOf(one(page.units))?.wkid ?? 109008
  const [name, points] = units[unit] ?? units[109008]
  const [width, height] = [(number(page.width) ?? 8.5) * points, (number(page.height) ?? 11) * points]
  const boxIn = (geometry: Cim | undefined): Placed['box'] | undefined => {
    const shape = shapeOf(geometry)
    const point = pointOf(geometry)
    if (!shape) return point && { x: point[0] * points, y: height - point[1] * points, width: 0, height: 0 }
    const [x0, y0, x1, y1] = boxOf(shape.rings)
    return { x: x0 * points, y: height - y1 * points, width: (x1 - x0) * points, height: (y1 - y0) * points }
  }
  const elementsOf = (list: unknown, depth = 0): LayoutElement[] =>
    many(list).flatMap((e): LayoutElement[] => {
      const graphic = one(e.graphic)
      const geometry = one(graphic?.shape) ?? one(graphic?.polygon) ?? one(graphic?.line) ?? one(graphic?.box)
      const frame = lookOf(one(one(e.graphicFrame)?.backgroundSymbol), one(one(e.graphicFrame)?.borderSymbol))
      const placed: Placed = {
        name: text(e.name) ?? '',
        visible: flag(e.visible, true),
        box: boxIn(geometry ?? one(e.frame)) ?? { x: 0, y: 0, width: 0, height: 0 },
        rotation: number(e.rotation) ?? 0,
      }
      const of = given({ of: text(e.mapFrame) })
      const type = String(e.type ?? 'unknown').replace(/^CIM/, '')
      if (type === 'GroupElement' && depth < 20) return elementsOf(e.elements, depth + 1)
      if (type === 'MapFrame') {
        const view = one(e.view)
        const map = addressOf(text(e.uRI) ?? text(view?.viewableObjectPath) ?? '')
        const outline = shapeOf(one(e.frame))
        return [{ ...placed, kind: 'map', map, ...given({ view: viewOf(one(view?.camera)) }), frame, shape: outline ? frameShapeOf(outline) : 'rectangle' }] // prettier-ignore
      }
      if (type === 'Legend') {
        const items = many(e.items).map((item) => ({
          layer: addressOf(text(item.layer) ?? text(item.layerURI) ?? '') || (text(item.name) ?? ''),
          visible: flag(item.isVisible, true),
          showName: flag(item.showLayerName, true),
          showHeading: flag(item.showHeading, true),
        }))
        const [first] = many(e.items)
        const title = flag(e.showTitle) ? text(e.title) : undefined
        return [{ ...placed, kind: 'legend', ...of, ...given({ title }), font: fontOf(one(first?.labelSymbol) ?? one(first?.layerNameSymbol)), items, frame }] // prettier-ignore
      }
      if (/Scale(Line|Bar)$/.test(type)) {
        const count = (value: unknown) => number(value) ?? 0
        return [{ ...placed, kind: 'scaleBar', ...of, type, ...given({ units: crsOf(one(e.units))?.wkid, unitLabel: text(e.unitLabel) }), division: count(e.division), divisions: count(e.divisions) || 1, subdivisions: count(e.subdivisions), barHeight: count(e.barHeight), font: fontOf(one(e.labelSymbol)) }] // prettier-ignore
      }
      if (type === 'MarkerNorthArrow') {
        const sign = symbolOf(one(e.pointSymbol))
        const character = sign?.layers.flatMap((l) => (l.kind === 'marker' && l.character ? [l.character] : []))[0]
        const color = sign && plainLook(sign).fill
        return [{ ...placed, kind: 'northArrow', ...of, ...given({ character: character && { font: character.font, index: character.index }, color }) }] // prettier-ignore
      }
      const words = text(graphic?.text)
      if (words !== undefined && /Text/.test(graphic?.type ?? '')) {
        const symbol = one(one(graphic?.symbol)?.symbol) ?? one(graphic?.symbol)
        const align = ({ Center: 'center', Right: 'right' } as const)[text(symbol?.horizontalAlignment) ?? ''] ?? 'left'
        const anchor = ({ Top: 'top', Center: 'middle' } as const)[text(symbol?.verticalAlignment) ?? ''] ?? 'bottom'
        const own = one(graphic?.frame)
        const around = lookOf(one(own?.backgroundSymbol), one(own?.borderSymbol))
        return [{ ...placed, kind: 'text', text: words, font: fontOf(symbol), align, ...(placed.box.height ? {} : { anchor }), frame: around }] // prettier-ignore
      }
      if (graphic?.type === 'CIMPictureGraphic')
        return [{ ...placed, kind: 'picture', ...given({ url: text(graphic.pictureURL) }), frame }]
      const outline = shapeOf(geometry)
      if (graphic && outline)
        return [{ ...placed, kind: 'shape', shape: frameShapeOf(outline), look: lookOf(one(graphic.symbol)) }] // prettier-ignore
      return [{ ...placed, kind: 'other', type: graphic ? String(graphic.type).replace(/^CIM/, '') : type }]
    })
  return {
    id,
    name: text(cim.name) ?? 'Layout',
    page: { width, height, units: name },
    guides: many(page.guides).flatMap(({ position, orientation }) => {
      const at = number(position)
      if (at === undefined) return []
      return orientation === 'Vertical'
        ? [{ axis: 'x' as const, at: at * points }]
        : [{ axis: 'y' as const, at: height - at * points }]
    }),
    elements: elementsOf(cim.elements),
  }
}
