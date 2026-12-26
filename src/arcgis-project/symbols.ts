import type { LineCap, LineJoin, MarkerLayer, MarkerPlacement, SymbolEffect, SymbolLayer } from '../layout/symbol-layers.js' // prettier-ignore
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
  /** Those of the effects that `/layout` can draw, with their sizes. */
  shaped?: SymbolEffect[]
  cap?: LineCap
  join?: LineJoin
}
export type Fill = { kind: 'fill'; color: ProjectColor; effects?: string[]; shaped?: SymbolEffect[] }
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
  /** The same with its distances, where `/layout` can draw it. */
  place?: MarkerPlacement
}
export type SymbolPart = Stroke | Fill | Hatch | Gradient | Picture | Marker
export type ProjectSymbol = {
  geometry: 'point' | 'line' | 'polygon' | 'other'
  /** From the one on top to the lowest. Those switched off are left out. */
  layers: SymbolPart[]
  /** What of the symbol is not described, by name. */
  other: string[]
  /** Effects on every layer. */
  effects?: SymbolEffect[]
  /** Sizes by scale: of a point, a line or an outline, in points and evenly between the scales. */
  sizes?: { scale: number; size: number }[]
}

const bare = (type: unknown, ...affixes: string[]) =>
  affixes.reduce((name, affix) => name.replace(affix, ''), String(type ?? 'unknown').replace(/^CIM/, ''))

/** Effects by their CIM description: those that can be drawn, and the names of all but dashes. */
function effectsOf(cims: readonly Cim[]) {
  const others = cims.filter((e) => e.type !== 'CIMGeometricEffectDashes')
  const shaped = others.flatMap((e): SymbolEffect[] => {
    switch (bare(e.type, 'GeometricEffect')) {
      case 'Offset':
        return [{ type: 'offset', offset: number(e.offset) ?? 0 }]
      case 'Donut':
        return [{ type: 'donut', width: number(e.width) ?? 0 }]
      case 'Buffer':
        return [{ type: 'buffer', size: number(e.size) ?? 0 }]
      case 'Move':
        return [{ type: 'move', x: number(e.offsetX) ?? 0, y: number(e.offsetY) ?? 0 }]
      default:
        return []
    }
  })
  return {
    effects: others.length ? others.map((e) => bare(e.type, 'GeometricEffect')) : undefined,
    shaped: shaped.length ? shaped : undefined,
  }
}
const ends: Record<string, 'both' | 'begin' | 'end'> = { Both: 'both', JustBegin: 'begin', JustEnd: 'end', LineBeginning: 'begin', LineEnd: 'end' } // prettier-ignore
/** A CIM placement as `/layout` draws it. */
function placementOf(cim: Cim | undefined): MarkerPlacement | undefined {
  const angled = flag(cim?.angleToLine) || undefined
  switch (cim && bare(cim.type, 'MarkerPlacement')) {
    case 'AlongLineSameSize': {
      const template = numbers(cim!.placementTemplate).filter((n) => n > 0)
      return template.length ? given({ at: 'along' as const, spacing: template.reduce((a, b) => a + b) / template.length, angled }) : undefined // prettier-ignore
    }
    case 'AtExtremities':
      return ends[text(cim!.extremityPlacement) ?? 'Both'] && given({ at: 'ends' as const, which: ends[text(cim!.extremityPlacement) ?? 'Both'], angled }) // prettier-ignore
    case 'OnVertices':
      return given({ at: 'vertices' as const, angled })
    case 'OnLine': {
      const where = text(cim!.relativeTo) ?? 'LineMiddle'
      return where === 'LineMiddle' ? given({ at: 'middle' as const, angled }) : ends[where] && given({ at: 'ends' as const, which: ends[where], angled }) // prettier-ignore
    }
    case 'InsidePolygon':
      return given({
        at: 'fill' as const,
        stepX: number(cim!.stepX) || 10,
        stepY: number(cim!.stepY) || 10,
        shifted: flag(cim!.shiftOddRows) || undefined,
        random: (text(cim!.gridType) ?? 'Fixed') !== 'Fixed' || undefined,
      })
    case 'PolygonCenter':
      return { at: 'center' }
  }
}
const caps: Record<string, LineCap> = { Butt: 'butt', Round: 'round', Square: 'square' }
const joins: Record<string, LineJoin> = { Bevel: 'bevel', Round: 'round', Miter: 'miter' }

function strokeOf(cim: Cim): Stroke | undefined {
  const color = colorOf(one(cim.color))
  if (!color) return
  const effects = many(cim.effects)
  const dash = numbers(effects.find((e) => e.type === 'CIMGeometricEffectDashes')?.dashTemplate)
  return given<Stroke>({
    kind: 'stroke',
    color,
    width: number(cim.width) ?? 0,
    dash: dash.some((length) => length > 0) ? dash : undefined,
    ...effectsOf(effects),
    cap: caps[text(cim.capStyle) ?? ''],
    join: joins[text(cim.joinStyle) ?? ''],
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
  const base = given<Marker>({ kind: 'marker', size, parts: [], placement: placement && bare(placement.type, 'MarkerPlacement'), place: placementOf(placement) }) // prettier-ignore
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
  const sizes = many(cim?.scaleDependentSizeVariation).flatMap((each) => {
    const [scale, size] = [number(each.scale), number(each.size)]
    return scale !== undefined && scale > 0 && size !== undefined ? [{ scale, size }] : []
  })
  const layers = many(symbol.symbolLayers).flatMap((layer): SymbolPart[] => {
    if (!flag(layer.enable, true)) return []
    switch (layer.type) {
      case 'CIMSolidStroke':
        return [strokeOf(layer)].flatMap((stroke) => stroke ?? [])
      case 'CIMSolidFill': {
        const color = colorOf(one(layer.color))
        return color ? [given<Fill>({ kind: 'fill', color, ...effectsOf(many(layer.effects)) })] : []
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
  return given<ProjectSymbol>({
    geometry: kinds[symbol.type ?? ''] ?? 'other',
    layers,
    other: [...new Set(other)],
    effects: effectsOf(many(symbol.effects)).shaped,
    sizes: sizes.length > 1 ? sizes : undefined,
  })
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

/**
 * The same symbol for `MapSymbolLayers` and `symbolLayerMarks`, layer by layer, the first on top. `lost` names what they
 * can't draw: pictures, signs of a font, gradients and the rarer effects.
 */
export function layeredLook(symbol: ProjectSymbol): { layers: SymbolLayer[]; lost: string[] } {
  const known = new Set(['Offset', 'Donut', 'Buffer', 'Move'])
  const lost = symbol.other.filter((name) => !known.has(name.replace('Effect ', '')))
  const paint = (color: ProjectColor) => ({ color: color.hex, ...(color.alpha < 1 ? { opacity: color.alpha } : {}) })
  const shape = (part: { effects?: string[]; shaped?: SymbolEffect[] }) => {
    lost.push(...(part.effects ?? []).filter((name) => !known.has(name)).map((name) => `${name} effect`))
    const effects = [...(symbol.effects ?? []), ...(part.shaped ?? [])]
    return effects.length ? { effects } : {}
  }
  const layers = symbol.layers.flatMap((part): SymbolLayer[] => {
    switch (part.kind) {
      case 'stroke':
        if (!seen(part) || !(part.width > 0)) return []
        return [given<SymbolLayer>({ kind: 'stroke', ...paint(part.color), width: part.width, cap: part.cap, join: part.join, dash: part.dash, ...shape(part) })] // prettier-ignore
      case 'fill':
        return seen(part) ? [{ kind: 'fill', ...paint(part.color), ...shape(part) }] : []
      case 'hatch':
        return part.lines.map((line) => given<SymbolLayer>({ kind: 'hatch', ...paint(line.color), width: line.width, angle: part.angle, separation: part.separation, dash: line.dash })) // prettier-ignore
      case 'gradient': {
        lost.push('Gradient fill')
        const color = part.colors[Math.floor(part.colors.length / 2)]
        return color ? [{ kind: 'fill', ...paint(color) }] : []
      }
      case 'picture':
        lost.push(symbol.geometry === 'polygon' ? 'Picture fill' : 'Picture marker')
        return []
      case 'marker': {
        if (part.character) lost.push(`Sign of the font ${part.character.font}`)
        if (part.placement && !part.place) lost.push(`${part.placement} markers`)
        const layer = markerLayer(part)
        return layer ? [{ ...layer, ...shape({}) }] : []
      }
    }
  })
  return { layers, lost: [...new Set(lost)] }
}
/** A marker's outlines in shares of its size, with y downwards; the colours of the largest one can be changed. */
function markerLayer({ size, parts, place }: Marker): MarkerLayer | undefined {
  const shown = parts.filter((part) => part.fill?.alpha || part.stroke?.color.alpha)
  if (!shown.length || !(size > 0)) return
  const reach = (part: MarkerPart) => Math.max(...part.shape.rings.flat().map(([x, y]) => Math.hypot(x, y)))
  const filled = shown.filter((part) => part.fill?.alpha)
  const main = (filled.length ? filled : shown).reduce((a, b) => (reach(b) > reach(a) ? b : a))
  const share = (n: number) => Math.round((n / size) * 1e4) / 1e4
  const paint = (color: ProjectColor) => color.hex + (color.alpha < 1 ? Math.round(color.alpha * 255).toString(16).padStart(2, '0') : '') // prettier-ignore
  return given<MarkerLayer>({
    kind: 'marker',
    shape: main.name,
    size,
    fill: main.fill?.alpha ? main.fill.hex : null,
    outline: main.stroke?.color.alpha ? main.stroke.color.hex : null,
    width: main.stroke?.width ?? 0,
    opacity: shown.length === 1 && main.fill && main.fill.alpha < 1 ? main.fill.alpha : undefined,
    parts: shown.map((part) => {
      const own = part === main
      return given({
        rings: part.shape.rings.map((ring) => ring.map(([x, y]) => [share(x), share(-y)] as const)),
        closed: part.shape.closed,
        fill: part.fill?.alpha ? (own && (part.fill.alpha === 1 || shown.length === 1) ? 'fill' : paint(part.fill)) : undefined, // prettier-ignore
        stroke: part.stroke?.color.alpha ? (own ? 'outline' : paint(part.stroke.color)) : undefined,
        width: part.stroke && !own ? share(part.stroke.width) : undefined,
      })
    }),
    placement: place,
  })
}
