import { flag, given, many, number, numbers, one, text, type Cim } from './cim.js'
import { colorOf, rampOf, type ProjectColor } from './colors.js'
import { boxOf, nameOfShape, pointOf, shapeOf, type Shape, type ShapeName, type ShapePoint } from './shapes.js'

/* Every length is in points, as in ArcGIS Pro. */
export type Stroke = {
  kind: 'stroke'
  color: ProjectColor
  width: number
  /** Lengths of dash, gap, dash… */
  dash?: number[]
  /** Effects on the geometry other than dashes: `Offset`, `Buffer`… */
  effects?: string[]
}
export type Fill = { kind: 'fill'; color: ProjectColor; effects?: string[] }
export type Hatch = { kind: 'hatch'; angle: number; separation: number; lines: Stroke[] }
export type Gradient = { kind: 'gradient'; colors: ProjectColor[] }
/** A picture, repeated over an area or drawn once as a marker. */
export type Picture = {
  kind: 'picture'
  /** A `data:` address. */
  url: string
  /** A marker's height, or that of the repeated tile. */
  height: number
  /** Colours of the picture that are shown as others. */
  swaps: [from: string, to: ProjectColor][]
  tint?: ProjectColor
}
/** One shape of a marker. */
export type MarkerPart = {
  /** Its outlines, in points from the place it marks, with y upwards. */
  shape: Shape
  name: ShapeName
  fill?: ProjectColor
  stroke?: { color: ProjectColor; width: number }
}
export type Marker = {
  kind: 'marker'
  size: number
  /** From the lowest to the one on top. */
  parts: MarkerPart[]
  /** A sign out of a font, which only that font can draw. */
  character?: { font: string; index: number; color?: ProjectColor }
  /** How markers are laid out along a line or in an area: `AlongLineSameSize`, `InsidePolygon`… */
  placement?: string
}
export type SymbolPart = Stroke | Fill | Hatch | Gradient | Picture | Marker
export type ProjectSymbol = {
  geometry: 'point' | 'line' | 'polygon' | 'other'
  /** From the one on top to the lowest. Those switched off are left out. */
  layers: SymbolPart[]
  /** What of the symbol is not described, by name. */
  other: string[]
}

const bare = (type: unknown, ...affixes: string[]) =>
  affixes.reduce((name, affix) => name.replace(affix, ''), String(type ?? 'unknown').replace(/^CIM/, ''))

function strokeOf(cim: Cim): Stroke | undefined {
  const color = colorOf(one(cim.color))
  if (!color) return
  const effects = many(cim.effects)
  const dash = numbers(effects.find((e) => e.type === 'CIMGeometricEffectDashes')?.dashTemplate)
  const others = effects
    .filter((e) => e.type !== 'CIMGeometricEffectDashes')
    .map((e) => bare(e.type, 'GeometricEffect'))
  return given<Stroke>({
    kind: 'stroke',
    color,
    width: number(cim.width) ?? 0,
    dash: dash.some((length) => length > 0) ? dash : undefined,
    effects: others.length ? others : undefined,
  })
}
function pictureOf(cim: Cim, height: number): Picture {
  const swaps = many(cim.colorSubstitutions).flatMap((swap): Picture['swaps'] => {
    const [from, to] = [colorOf(one(swap.oldColor)), colorOf(one(swap.newColor))]
    return from && to ? [[from.hex, to]] : []
  })
  return given<Picture>({ kind: 'picture', url: text(cim.url) ?? '', height, swaps, tint: colorOf(one(cim.tintColor)) })
}

function markerOf(cim: Cim, other: string[]): Marker {
  const size = number(cim.size) ?? 0
  const placement = one(cim.markerPlacement)
  const base = given<Marker>({ kind: 'marker', size, parts: [], placement: placement && bare(placement.type, 'MarkerPlacement') }) // prettier-ignore
  const frame = shapeOf(one(cim.frame))
  const graphics = many(cim.markerGraphics).flatMap((graphic) => {
    const shape = shapeOf(one(graphic.geometry))
    if (!shape) other.push('Text or a point in a marker')
    return shape ? [{ shape, symbol: symbolOf(one(graphic.symbol)) }] : []
  })
  if (!graphics.length) return base
  const inside = flag(cim.respectFrame, !!frame) && frame ? frame.rings : graphics.flatMap(({ shape }) => shape.rings)
  const [x0, y0, x1, y1] = boxOf(inside)
  const scale = size / (y1 - y0 || x1 - x0 || 1)
  const strokes = flag(cim.scaleSymbolsProportionally) ? scale : 1
  // The marker's middle lies on the feature, unless its anchor is elsewhere.
  const anchor = pointOf(one(cim.anchorPoint)) ?? [0, 0]
  const relative = text(cim.anchorPointUnits) !== 'Absolute'
  const [ax, ay] = relative ? [anchor[0] * (x1 - x0) * scale, anchor[1] * size] : anchor
  const angle = ((number(cim.rotation) ?? 0) * Math.PI) / (flag(cim.rotateClockwise) ? -180 : 180)
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  const [dx, dy] = [number(cim.offsetX) ?? 0, number(cim.offsetY) ?? 0]
  const place = ([x, y]: ShapePoint): ShapePoint => {
    const [u, v] = [(x - (x0 + x1) / 2) * scale - ax, (y - (y0 + y1) / 2) * scale - ay]
    return [u * cos - v * sin + dx, u * sin + v * cos + dy]
  }
  // The first graphic lies on top, as the first layer does.
  const parts = [...graphics].reverse().flatMap(({ shape, symbol }): MarkerPart[] => {
    if (!symbol) return []
    other.push(...symbol.other)
    const own: Shape = { closed: shape.closed, rings: shape.rings.map((ring) => ring.map(place)) }
    const fill = symbol.layers.find((l): l is Fill => l.kind === 'fill')
    const stroke = symbol.layers.find((l): l is Stroke => l.kind === 'stroke' && l.width > 0)
    return [
      given<MarkerPart>({
        shape: own,
        name: nameOfShape(own),
        fill: fill?.color,
        stroke: stroke && { color: stroke.color, width: stroke.width * strokes },
      }),
    ]
  })
  return { ...base, parts }
}

/** A symbol, or the reference to one that renderers and labels hold. */
export function symbolOf(cim: Cim | undefined): ProjectSymbol | undefined {
  const symbol = cim?.type === 'CIMSymbolReference' ? one(cim.symbol) : cim
  if (!symbol) return
  const other: string[] = []
  if (many(cim?.primitiveOverrides).length) other.push('Attribute-driven symbology')
  if (many(symbol.effects).length)
    other.push(...many(symbol.effects).map((e) => `Effect ${bare(e.type, 'GeometricEffect')}`))
  const layers = many(symbol.symbolLayers).flatMap((layer): SymbolPart[] => {
    if (!flag(layer.enable, true)) return []
    switch (layer.type) {
      case 'CIMSolidStroke':
        return [strokeOf(layer)].flatMap((stroke) => stroke ?? [])
      case 'CIMSolidFill': {
        const color = colorOf(one(layer.color))
        const effects = many(layer.effects).map((e) => bare(e.type, 'GeometricEffect'))
        return color ? [given<Fill>({ kind: 'fill', color, effects: effects.length ? effects : undefined })] : []
      }
      case 'CIMHatchFill': {
        const lines = symbolOf(one(layer.lineSymbol))?.layers.filter((l): l is Stroke => l.kind === 'stroke') ?? []
        return [{ kind: 'hatch', angle: number(layer.rotation) ?? 0, separation: number(layer.separation) ?? 5, lines }]
      }
      case 'CIMGradientFill':
        return [{ kind: 'gradient', colors: (rampOf(one(layer.colorRamp))?.stops ?? []).map(([, color]) => color) }]
      case 'CIMPictureFill':
        return [pictureOf(layer, number(layer.height) ?? 0)]
      case 'CIMPictureMarker':
        return [pictureOf(layer, number(layer.size) ?? 0)]
      case 'CIMVectorMarker':
        return [markerOf(layer, other)]
      case 'CIMCharacterMarker': {
        const inner = symbolOf(one(layer.symbol))?.layers.find((l): l is Fill => l.kind === 'fill')
        const character = given({ font: text(layer.fontFamilyName) ?? '', index: number(layer.characterIndex) ?? 0, color: inner?.color }) // prettier-ignore
        return [{ kind: 'marker', size: number(layer.size) ?? 0, parts: [], character }]
      }
      default:
        other.push(bare(layer.type))
        return []
    }
  })
  const kinds: Record<string, ProjectSymbol['geometry']> = {
    CIMPointSymbol: 'point',
    CIMLineSymbol: 'line',
    CIMPolygonSymbol: 'polygon',
  }
  return { geometry: kinds[symbol.type ?? ''] ?? 'other', layers, other: [...new Set(other)] }
}

/** The few properties simple symbols have, for a map that draws only those. */
export type PlainLook = {
  /** The fill of an area or a marker. Left out where there is none. */
  fill?: ProjectColor
  /** The colour of a line, or the outline of an area or a marker. */
  line?: ProjectColor
  width: number
  dash?: number[]
  /** A wider line under the line. */
  casing?: { color: ProjectColor; width: number }
  /** A marker's height. */
  size?: number
  shape?: ShapeName
  /** Everything a point symbol draws, from the lowest part up. Draw these where `shape` is `other`. */
  parts?: MarkerPart[]
  hatch?: Hatch
  crossed?: boolean
  picture?: Picture
  /** What of the symbol these properties leave out, by name. */
  lost: string[]
}
const seen = <T extends { color: ProjectColor }>(part: T) => part.color.alpha > 0

export function plainLook(symbol: ProjectSymbol): PlainLook {
  const lost = [...symbol.other]
  const strokes = symbol.layers.filter((l): l is Stroke => l.kind === 'stroke' && l.width > 0 && seen(l))
  const markers = symbol.layers.filter((l): l is Marker => l.kind === 'marker')
  const pictures = symbol.layers.filter((l): l is Picture => l.kind === 'picture')
  const [picture] = pictures
  for (const stroke of strokes) lost.push(...(stroke.effects ?? []).map((name) => `${name} effect`))
  if (symbol.geometry === 'point') {
    for (const { character } of markers) if (character) lost.push(`Sign of the font ${character.font}`)
    const parts = [...markers].reverse().flatMap((marker) => marker.parts)
    const shown = parts.filter(
      (part) => (part.fill && part.fill.alpha > 0) || (part.stroke && part.stroke.color.alpha > 0),
    )
    const [x0, y0, x1, y1] = boxOf(shown.flatMap((part) => part.shape.rings))
    const [only] = shown
    const middle = Math.max(Math.abs(x0 + x1), Math.abs(y0 + y1)) / 2 < 0.05 * (y1 - y0)
    const font = markers.find((marker) => marker.character)
    const size = shown.length ? y1 - y0 : (picture?.height ?? font?.size ?? markers[0]?.size ?? 0)
    return given<PlainLook>({
      fill: only?.fill?.alpha ? only.fill : font?.character?.color,
      line: only?.stroke?.color.alpha ? only.stroke.color : undefined,
      width: only?.stroke?.width ?? 0,
      size,
      shape: shown.length === 1 && middle ? only.name : shown.length ? 'other' : 'circle',
      parts: shown,
      picture,
      lost,
    })
  }
  if (markers.length) lost.push(symbol.geometry === 'line' ? 'Markers along the line' : 'Markers in the area')
  const [main, ...under] = strokes
  if (symbol.geometry === 'line') {
    const below = under.filter((stroke) => stroke.width > (main?.width ?? 0)).sort((a, b) => b.width - a.width)[0]
    if (under.length > (below ? 1 : 0)) lost.push('More lines of the symbol')
    return given<PlainLook>({ line: main?.color, width: main?.width ?? 0, dash: main?.dash, casing: below && { color: below.color, width: below.width }, lost }) // prettier-ignore
  }
  const hatches = symbol.layers.filter((l): l is Hatch => l.kind === 'hatch' && l.lines.some(seen))
  const fills = symbol.layers.filter((l): l is Fill => l.kind === 'fill' && seen(l))
  // A band along the edge is not a fill of the area.
  const whole = fills.filter((fill) => !fill.effects?.includes('Donut'))
  for (const fill of fills) lost.push(...(fill.effects ?? []).map((name) => `${name} effect`))
  const gradient = symbol.layers.find((l): l is Gradient => l.kind === 'gradient')
  if (gradient) lost.push('Gradient fill')
  if (under.length) lost.push('More outlines of the symbol')
  return given<PlainLook>({
    fill: whole[0]?.color ?? gradient?.colors[Math.floor(gradient.colors.length / 2)],
    line: main?.color,
    width: main?.width ?? 0,
    dash: main?.dash,
    hatch: hatches[0],
    crossed: hatches.length > 1 || undefined,
    picture,
    lost: [...new Set(lost)],
  })
}
