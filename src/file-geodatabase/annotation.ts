/**
 * Geodatabase annotation: a polygon for the box of each text, attributes for its words, font and size, and a binary
 * `Element` for what has no attribute, which is mostly its colour and, for text along a curve, the path it follows.
 */
import type { Position } from 'geojson'
import { type Cim, number, one, text } from '../arcgis-project/cim.js'
import { colorOf } from '../arcgis-project/colors.js'
import { fontOf, type ProjectFont } from '../arcgis-project/labels.js'
import { each, inside } from './domains.js'

export type AnnotationSymbol = { id: number; name: string; font: ProjectFont }
/** What an annotation feature class says of all its texts. */
export type AnnotationDesign = {
  /** The scale at which its texts have the size that `FontSize` gives, in points. */
  referenceScale: number
  /** The symbols that the field `SymbolID` names. */
  symbols: AnnotationSymbol[]
}
/** What `Element` holds of one text besides its attributes. */
export type AnnotationElement = {
  /** Degrees counter-clockwise. The attribute `Angle` can lag behind it. */
  angle?: number
  /** `#rrggbb`, where it is not its symbol's. */
  color?: string
  /** 0 to 1. */
  opacity?: number
  halo?: { color: string; size: number }
  /** Extra room between lines, in points. */
  leading?: number
  /** The line under the letters, in the layer's own coordinates, where that is not straight: a part for each word or so. */
  path?: Position[][]
}

const parsed = (json: string): unknown => {
  try {
    return JSON.parse(json)
  } catch {
    return undefined
  }
}

/** Reads the design from a table's definition. Null for a table that is no annotation. */
export function annotationIn(xml: string): AnnotationDesign | null {
  if (!xml.includes('<Key>ReferenceScale</Key>')) return null
  const known = new Map(each(xml, 'PropertySetProperty').map((p) => [inside(p, 'Key'), inside(p, 'Value')]))
  const referenceScale = Number(known.get('ReferenceScale'))
  if (!(referenceScale > 0)) return null
  const list = parsed(known.get('SymbolCollection') ?? '[]')
  const symbols = (Array.isArray(list) ? (list as Cim[]) : []).flatMap((entry): AnnotationSymbol[] => {
    const symbol = one(entry?.symbol)
    // The first symbol's number, 0, is left out.
    return symbol ? [{ id: number(entry.iD ?? entry.id) ?? 0, name: text(entry.name) ?? '', font: fontOf(symbol) }] : []
  })
  return { referenceScale, symbols }
}

const steps = 12
/** The corners of a curve of Esri's JSON; Bézier curves are followed, any other kind goes straight to its end. */
function followed(curve: unknown[]): Position[] {
  const out: Position[] = []
  for (const part of curve) {
    if (Array.isArray(part)) out.push([Number(part[0]), Number(part[1])])
    else {
      const bezier = one(part)?.b as Position[] | undefined
      const [end, c1, c2] = bezier ?? []
      const from = out.at(-1)
      if (from && end && c1 && c2)
        for (let i = 1; i <= steps; i++) {
          const [t, u] = [i / steps, 1 - i / steps]
          out.push(
            [0, 1].map((k) => u ** 3 * from[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t ** 3 * end[k]),
          )
        }
      else {
        const last = (Object.values(one(part) ?? {}).find(Array.isArray) as Position[] | undefined)?.[0]
        if (Array.isArray(last)) out.push([Number(last[0]), Number(last[1])])
      }
    }
  }
  return out.filter((at) => at.every(Number.isFinite))
}
/** The lines a text stands on, from Esri's JSON. A line of two corners is straight, and its box says as much. */
function pathIn(value: unknown): Position[][] {
  const shape = one(value)
  if (!shape) return []
  if (Array.isArray(shape.ga)) return shape.ga.flatMap(pathIn)
  if (shape.g) return pathIn(shape.g)
  const paths = (shape.curvePaths ?? shape.paths ?? (shape.points ? [shape.points] : [])) as unknown[][]
  return (Array.isArray(paths) ? paths : []).map(followed).filter((path) => path.length > 1)
}

/** Reads an `Element` as ArcGIS Pro writes it. Null for one of ArcMap or one that is damaged. */
export function readElement(bytes: Uint8Array): AnnotationElement | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const found: AnnotationElement = {}
  let at = 0
  const varuint = () => {
    let value = 0
    for (let place = 1; ; place *= 128) {
      const byte = view.getUint8(at++)
      value += (byte & 127) * place
      if (byte < 128) return value
    }
  }
  const straight = (path: Position[][]) => path.length < 2 && path.every((line) => line.length < 3)
  const colored = (value: unknown) => {
    const color = colorOf(one(value))
    if (color) Object.assign(found, { color: color.hex, ...(color.alpha < 1 && { opacity: color.alpha }) })
  }
  try {
    while (at < bytes.length) {
      const tag = varuint()
      const [field, kind] = [Math.floor(tag / 8), tag % 8]
      if (kind === 0) varuint()
      else if (kind === 5) at += 4
      else if (kind === 1) {
        const value = view.getFloat64(at, true)
        at += 8
        if (field === 8) found.angle = value
        if (field === 21 && value) found.leading = value
      } else if (kind === 2) {
        const size = varuint()
        const words = new TextDecoder().decode(bytes.subarray(at, at + size))
        at += size
        if (field === 1 && words !== '1') return null
        if (field === 17) colored(parsed(words))
        if (field === 5 && words[0] === '{') {
          const path = pathIn(parsed(words))
          if (!straight(path)) found.path = path
        }
        if (field === 3) {
          // A symbol of its own is kept with the whole text.
          const graphic = one(parsed(words))
          const font = fontOf(one(graphic?.symbol))
          if (font.color) Object.assign(found, { color: font.color.hex, ...(font.color.alpha < 1 && { opacity: font.color.alpha }) }) // prettier-ignore
          if (font.halo?.color) found.halo = { color: font.halo.color.hex, size: font.halo.size }
          const symbol = one(one(graphic?.symbol)?.symbol)
          const [angle, leading, path] = [number(symbol?.angle), number(symbol?.lineGap), pathIn(graphic?.shape)]
          if (angle !== undefined) found.angle = angle
          if (leading) found.leading = leading
          if (path.length && !straight(path)) found.path = path
        }
      } else return null
    }
  } catch {
    return null
  }
  return at === bytes.length ? found : null
}
