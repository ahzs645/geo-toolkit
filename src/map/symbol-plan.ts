import {
  effectSums,
  markerMarks,
  symbolTile,
  type DrawMarker,
  type FillLayer,
  type HatchLayer,
  type MarkerLayer,
  type MarkerPlacement,
  type StrokeLayer,
  type SymbolLayer,
} from '../layout/symbol-layers.js'
import type { Mark, Point } from '../layout/marks.js'
import type { MapStyleImage } from './map-images.js'

/*
 * What MapLibre is told to draw for a symbol of several layers. Nothing here needs a map: `symbolPlan` answers with
 * layer specifications, and `MapSymbolLayers` puts them on one.
 */
/** Pixels of a map for a point of the page, at 96 pixels an inch. */
const px = 96 / 72
export type SymbolGeometry = 'point' | 'line' | 'polygon'
export interface PlannedLayer {
  /** The place in the symbol's own list that it draws. */
  index: number
  type: 'line' | 'fill' | 'symbol'
  layout: Record<string, unknown>
  paint: Record<string, unknown>
  /** Marks for the image that `icon-image` or `fill-pattern` names, and its size in points. */
  image?: { id: string; width: number; height: number; marks: readonly Mark[] }
  /** Draws points worked out of the features in place of the features. */
  places?: MarkerPlacement
}
/** The property that `withBandLimits` gives each area: the widest band that stays inside it, in pixels at zoom 0. */
export const BAND_LIMIT = '_band'
/** The property `markerPlaces` gives each place: the direction of the line there, clockwise from the right. */
export const PLACE_ANGLE = '_angle'

type Points = [number, number][]
const mercator = ([lng, lat]: readonly number[]): [number, number] => {
  const sin = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180)
  return [(lng / 360 + 0.5) * 512, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 512]
}
type Place = GeoJSON.Feature<GeoJSON.Point>

/** The lines of a feature: an area's are its edges. */
function linesOf(geometry: GeoJSON.Geometry | null): GeoJSON.Position[][] {
  switch (geometry?.type) {
    case 'LineString':
      return [geometry.coordinates]
    case 'MultiLineString':
    case 'Polygon':
      return geometry.coordinates
    case 'MultiPolygon':
      return geometry.coordinates.flat()
    case 'GeometryCollection':
      return geometry.geometries.flatMap(linesOf)
    default:
      return []
  }
}
const direction = (a: Point, b: Point) => (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
/** Where a placement other than a repeated one puts its markers, each with the feature's own properties. */
export function markerPlaces(
  data: GeoJSON.FeatureCollection,
  placement: MarkerPlacement,
  /** A point inside an area, for `center`. Left out, the middle of its outline's box. */
  inside?: (geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon) => GeoJSON.Position | null,
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features = data.features.flatMap((feature): Place[] => {
    const at = (coordinates: GeoJSON.Position, angle = 0): Place => ({ type: 'Feature', id: feature.id, geometry: { type: 'Point', coordinates }, properties: { ...feature.properties, [PLACE_ANGLE]: angle } }) // prettier-ignore
    const { geometry } = feature
    if (placement.at === 'center') {
      if (geometry?.type !== 'Polygon' && geometry?.type !== 'MultiPolygon') return []
      const middle = inside?.(geometry) ?? boxMiddle(geometry)
      return middle ? [at(middle)] : []
    }
    const area = geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon'
    return linesOf(geometry).flatMap((line): Place[] => {
      const flat: Points = line.map(mercator)
      const last = line.length - 1
      if (last < 1) return []
      if (placement.at === 'vertices')
        return line.slice(0, area ? last : undefined).map((point, i) => at(point, direction(flat[Math.max(0, i - 1)], flat[Math.min(last, i + 1)]))) // prettier-ignore
      if (placement.at === 'ends')
        return [
          // At its beginning a line's marker looks back, away from the line.
          ...(placement.which === 'end' ? [] : [at(line[0], direction(flat[1], flat[0]))]),
          ...(placement.which === 'begin' ? [] : [at(line[last], direction(flat[last - 1], flat[last]))]),
        ]
      if (placement.at !== 'middle') return []
      const steps = flat.slice(1).map((to, i) => Math.hypot(to[0] - flat[i][0], to[1] - flat[i][1]))
      let left = steps.reduce((a, b) => a + b, 0) / 2
      let i = 0
      while (i < steps.length - 1 && left > steps[i]) left -= steps[i++]
      const t = steps[i] ? left / steps[i] : 0
      const between = line[i].slice(0, 2).map((from, k) => from + (line[i + 1][k] - from) * t)
      return [at(between, direction(flat[i], flat[i + 1]))]
    })
  })
  return { type: 'FeatureCollection', features }
}
function boxMiddle(geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon): GeoJSON.Position | null {
  const points = linesOf(geometry).flat()
  if (!points.length) return null
  const middle = (k: 0 | 1) => {
    const [low, high] = points.reduce(([a, b], p) => [Math.min(a, p[k]), Math.max(b, p[k])], [Infinity, -Infinity])
    return (low + high) / 2
  }
  return [middle(0), middle(1)]
}
/** The areas with how wide a band along their edge can be before it leaves them on the other side: twice area by outline. */
export function withBandLimits(data: GeoJSON.FeatureCollection): GeoJSON.FeatureCollection {
  return {
    ...data,
    features: data.features.map((feature) => {
      let [area, outline] = [0, 0]
      for (const ring of linesOf(feature.geometry)) {
        const flat = ring.map(mercator)
        let sum = 0
        for (let i = 1; i < flat.length; i++) {
          sum += flat[i - 1][0] * flat[i][1] - flat[i][0] * flat[i - 1][1]
          outline += Math.hypot(flat[i][0] - flat[i - 1][0], flat[i][1] - flat[i - 1][1])
        }
        area += sum / 2
      }
      const limit = outline ? (2 * Math.abs(area)) / outline : 0
      return { ...feature, properties: { ...feature.properties, [BAND_LIMIT]: limit } }
    }),
  }
}

/** A size that grows with the zoom: how many times its own it is at some zooms, in between evenly. */
export type SizeStops = readonly (readonly [zoom: number, times: number])[]
const sized = (value: number, stops?: SizeStops): unknown =>
  stops?.length ? (stops.length === 1 ? value * stops[0][1] : ['interpolate', ['linear'], ['zoom'], ...stops.flatMap(([zoom, times]) => [zoom, value * times])]) : value // prettier-ignore

/** Room for marks about 0, 0, to each side. */
function reachOf(marks: readonly Mark[]) {
  let reach = 0
  const take = (...sides: number[]) => {
    reach = Math.max(reach, ...sides.map(Math.abs))
  }
  for (const mark of marks) {
    const edge = 'strokeWidth' in mark && mark.stroke ? (mark.strokeWidth ?? 1) : 0
    if (mark.type === 'path')
      for (const [x, y] of [mark.points, ...(mark.holes ?? [])].flat()) take(Math.abs(x) + edge, Math.abs(y) + edge)
    else if (mark.type === 'circle') take(Math.abs(mark.x) + mark.r + edge, Math.abs(mark.y) + mark.r + edge)
    else if (mark.type === 'text') take(Math.abs(mark.x) + mark.size, Math.abs(mark.y) + mark.size)
    else take(mark.x - edge, mark.y - edge, mark.x + mark.width + edge, mark.y + mark.height + edge)
  }
  return Math.ceil(reach + 0.5)
}
const names = new Map<string, string>()
/** MapLibre reads braces in an image's name as a field's, so a long description gets a short name. */
function nameOf(key: unknown) {
  const text = JSON.stringify(key)
  if (!names.has(text)) names.set(text, `symbol_${names.size}`)
  return names.get(text)!
}

export interface SymbolPlanOptions {
  /** How much of the symbol's own strength is left, 0 to 1. */
  strength?: number
  /** Widths, sizes and dashes by zoom. */
  stops?: SizeStops
  draw?: DrawMarker
}
/** The MapLibre layers that draw a symbol, the lowest first. */
export function symbolPlan(
  layers: readonly SymbolLayer[],
  geometry: SymbolGeometry,
  { strength = 1, stops, draw }: SymbolPlanOptions = {},
): PlannedLayer[] {
  return layers
    .flatMap((layer, index) => (layer.off ? [] : [{ layer, index }]))
    .reverse()
    .flatMap(({ layer, index }) => {
      const planned =
        layer.kind === 'marker'
          ? markerPlan(layer, geometry, strength, stops, draw)
          : geometry === 'point'
            ? []
            : layer.kind === 'stroke'
              ? strokePlan(layer, strength, stops)
              : layer.kind === 'hatch'
                ? geometry === 'polygon' ? tilePlan(layer, strength, draw) : []
                : fillPlan(layer, geometry, strength, stops) // prettier-ignore
      return planned.map((each) => ({ ...each, index }))
    })
}
type Planned = Omit<PlannedLayer, 'index'>
const moved = (prefix: string, x: number, y: number) =>
  x || y ? { [prefix + '-translate']: [x * px, -y * px], [prefix + '-translate-anchor']: 'viewport' } : {}

function strokePlan(layer: StrokeLayer, strength: number, stops?: SizeStops): Planned[] {
  const { grow, x, y } = effectSums(layer.effects)
  const { width, dash, cap = 'butt', join = 'miter' } = layer
  if (!(width > 0)) return []
  return [
    {
      type: 'line',
      layout: { 'line-cap': cap, 'line-join': join },
      paint: {
        'line-color': layer.color,
        'line-opacity': (layer.opacity ?? 1) * strength,
        'line-width': sized(width * px, stops),
        // MapLibre counts dashes in widths of the line, and offsets to its right or into an area.
        ...(dash?.some((n) => n > 0) ? { 'line-dasharray': dash.map((n) => Math.max(n, 0.01) / width) } : {}),
        ...(grow ? { 'line-offset': sized(-grow * px, stops) } : {}),
        ...moved('line', x, y),
      },
    },
  ]
}
function fillPlan(layer: FillLayer, geometry: SymbolGeometry, strength: number, stops?: SizeStops): Planned[] {
  const { grow, x, y, band } = effectSums(layer.effects)
  const opacity = (layer.opacity ?? 1) * strength
  const line = (width: unknown, offset: unknown, join: string): Planned => ({
    type: 'line',
    layout: { 'line-cap': 'round', 'line-join': join, 'line-miter-limit': 10 },
    paint: { 'line-color': layer.color, 'line-opacity': opacity, 'line-width': width, ...(offset ? { 'line-offset': offset } : {}), ...moved('line', x, y) }, // prettier-ignore
  })
  if (geometry === 'line') return grow > 0 ? [line(sized(grow * 2 * px, stops), 0, 'round')] : []
  if (band !== undefined) {
    // No wider than the area itself: that is known in pixels at zoom 0, and doubles with each.
    const at = (share: number) => [
      'interpolate',
      ['exponential', 2],
      ['zoom'],
      ...Array.from({ length: 13 }, (_, i) => i * 2).flatMap((zoom) => [
        zoom,
        ['-', ['*', share, ['min', band * px, ['*', ['coalesce', ['get', BAND_LIMIT], 1e6], 2 ** zoom]]], share < 1 ? grow * px : 0], // prettier-ignore
      ]),
    ]
    return [line(at(1), at(0.5), 'miter')]
  }
  return [
    {
      type: 'fill',
      layout: {},
      paint: { 'fill-color': layer.color, 'fill-opacity': opacity, 'fill-antialias': false, ...moved('fill', x, y) },
    },
    ...(grow > 0 ? [line(sized(grow * px, stops), sized((-grow / 2) * px, stops), 'round')] : []),
  ]
}
function tilePlan(layer: HatchLayer | MarkerLayer, strength: number, draw?: DrawMarker): Planned[] {
  const { x, y } = effectSums(layer.effects)
  const opaque = { ...layer, opacity: 1 }
  const one = symbolTile(opaque, draw)
  if (!one) return []
  // An image has whole pixels, so a tile of several keeps the lines closer to where they belong.
  const { width, height, marks } = symbolTile(opaque, draw, Math.max(1, Math.ceil(24 / Math.max(one.width, one.height))))! // prettier-ignore
  if (width > 1000 || height > 1000) return []
  const id = nameOf([opaque, 'tile'])
  return [
    {
      type: 'fill',
      layout: {},
      paint: { 'fill-pattern': id, 'fill-opacity': (layer.opacity ?? 1) * strength, ...moved('fill', x, y) },
      image: { id, width, height, marks },
    },
  ]
}
const shift = (mark: Mark, dx: number, dy: number): Mark =>
  mark.type === 'path'
    ? { ...mark, points: mark.points.map(([x, y]) => [x + dx, y + dy] as const), ...(mark.holes ? { holes: mark.holes.map((hole) => hole.map(([x, y]) => [x + dx, y + dy] as const)) } : {}) } // prettier-ignore
    : { ...mark, x: mark.x + dx, y: mark.y + dy }
function markerPlan(
  layer: MarkerLayer,
  geometry: SymbolGeometry,
  strength: number,
  stops: SizeStops | undefined,
  draw?: DrawMarker,
): Planned[] {
  // prettier-ignore
  const { placement, opacity = 1 } = layer
  if (geometry === 'polygon' && placement?.at === 'fill') return tilePlan(layer, strength, draw)
  const { grow, x, y } = effectSums(layer.effects)
  const most = Math.max(1, ...(stops ?? []).map(([, times]) => times))
  const marks = markerMarks({ ...layer, opacity: 1, dx: (layer.dx ?? 0) + x, dy: (layer.dy ?? 0) + y + grow }, draw)
  const side = reachOf(marks) * 2
  const id = nameOf([{ ...layer, opacity: 1, placement: undefined }, most, 'marker'])
  const image = { id, width: side * most, height: side * most, marks: most === 1 ? marks.map((mark) => shift(mark, side / 2, side / 2)) : marks.map((mark) => shift(scaled(mark, most), (side * most) / 2, (side * most) / 2)) } // prettier-ignore
  const angled = placement && 'angled' in placement && placement.angled
  const along = placement?.at === 'along' && geometry !== 'point'
  const places = geometry !== 'point' && !along ? (placement ?? { at: geometry === 'line' ? 'middle' : 'center' }) : undefined // prettier-ignore
  return [
    {
      type: 'symbol',
      layout: {
        'icon-image': id,
        'icon-size': most === 1 && !stops?.length ? 1 : sized(1 / most, stops),
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        ...(along ? { 'symbol-placement': 'line', 'symbol-spacing': Math.max(1, placement.spacing * px) } : {}),
        'icon-rotation-alignment': angled ? 'map' : 'viewport',
        ...(places && angled ? { 'icon-rotate': ['get', PLACE_ANGLE] } : {}),
      },
      paint: { 'icon-opacity': opacity * strength },
      image,
      ...(places ? { places: places as MarkerPlacement } : {}),
    },
  ]
}
function scaled(mark: Mark, k: number): Mark {
  const at = ([x, y]: Point): Point => [x * k, y * k]
  if (mark.type === 'path') return { ...mark, points: mark.points.map(at), ...(mark.holes ? { holes: mark.holes.map((hole) => hole.map(at)) } : {}), ...(mark.strokeWidth ? { strokeWidth: mark.strokeWidth * k } : {}) } // prettier-ignore
  if (mark.type === 'circle') return { ...mark, x: mark.x * k, y: mark.y * k, r: mark.r * k, ...(mark.strokeWidth ? { strokeWidth: mark.strokeWidth * k } : {}) } // prettier-ignore
  if (mark.type === 'text') return { ...mark, x: mark.x * k, y: mark.y * k, size: mark.size * k }
  return { ...mark, x: mark.x * k, y: mark.y * k, width: mark.width * k, height: mark.height * k }
}

/** Draws marks on a canvas, in points: a page, a tile or a marker. Images of a page are left out. */
export function paintMarks(paint: CanvasRenderingContext2D, marks: readonly Mark[]) {
  for (const mark of marks) {
    if (mark.type === 'image' || mark.type === 'text') continue
    const shape = new Path2D()
    if (mark.type === 'rect') shape.rect(mark.x, mark.y, mark.width, mark.height)
    else if (mark.type === 'circle') shape.arc(mark.x, mark.y, mark.r, 0, 2 * Math.PI)
    else
      for (const ring of [mark.points, ...(mark.holes ?? [])]) {
        ring.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)))
        if (mark.closed) shape.closePath()
      }
    paint.save()
    if (mark.fill) {
      paint.globalAlpha = mark.opacity ?? 1
      paint.fillStyle = mark.fill
      paint.fill(shape, 'evenodd')
    }
    if (mark.stroke && (mark.strokeWidth ?? 1) > 0) {
      paint.globalAlpha = mark.strokeOpacity ?? 1
      paint.strokeStyle = mark.stroke
      paint.lineWidth = mark.strokeWidth ?? 1
      paint.lineCap = mark.cap ?? 'butt'
      paint.lineJoin = mark.join ?? 'miter'
      paint.setLineDash([...(mark.dash ?? [])])
      paint.stroke(shape)
    }
    paint.restore()
  }
}
/** Pixels of a canvas for one of the map's: sharp on a screen with twice as many. */
const ratio = 2
const images = new Map<string, MapStyleImage>()
/** The image a planned layer names, drawn once. */
export function symbolImage({ id, width, height, marks }: NonNullable<PlannedLayer['image']>): MapStyleImage {
  let image = images.get(id)
  if (!image) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * px * ratio))
    canvas.height = Math.max(1, Math.round(height * px * ratio))
    const paint = canvas.getContext('2d', { willReadFrequently: true })!
    paint.scale(canvas.width / width, canvas.height / height)
    paintMarks(paint, marks)
    const { data } = paint.getImageData(0, 0, canvas.width, canvas.height)
    images.set(id, (image = { id, width: canvas.width, height: canvas.height, data, pixelRatio: ratio }))
  }
  return image
}
