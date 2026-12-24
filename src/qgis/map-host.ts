/**
 * QGIS's map canvas on a MapLibre map: the view both ways, layers with their QGIS symbols, labels and pictures of the map.
 * Python draws rubber bands and the like on a canvas of its own above the map.
 */
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import type {
  ExpressionSpecification,
  FilterSpecification,
  GeoJSONSource,
  ImageSource,
  LayerSpecification,
  Map as MapLibreMap,
} from 'maplibre-gl'
import { brushPicture, css, hatchPicture, markPicture, type Mark, type Picture, type Rgba } from './marks.js'
import { call, type PyCall } from './python-proxy.js'

const R = 6378137
const WORLD = 2 * Math.PI * R
export type QgisView = { x: number; y: number; unit: number; width: number; height: number; bearing: number }
const toMercator = (lng: number, lat: number) => [(lng * Math.PI * R) / 180, R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))] // prettier-ignore
const fromMercator = (x: number, y: number): [number, number] => [(x / R) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)] // prettier-ignore

type Step = { draw: 'marker' | 'line' | 'fill' | 'hatch' | 'along' | 'centre'; opacity: number } & Record<
  string,
  unknown
>
type Labels = {
  text: Record<string, string>
  size: number
  color: Rgba
  font: string
  bold: boolean
  italic: boolean
  halo: Rgba | null
  haloWidth: number
  line: boolean
  offset: [number, number]
  all: boolean
}
type VectorLook = {
  symbols: Step[][]
  use: Record<string, number[]> | null
  legend: { label: string; symbol: number }[]
  labels?: Labels
  heatmap?: { radius: number; weight: string; colors: Rgba[] }
}
export type RasterLook = {
  renderer: string
  band: number
  opacity: number
  bands?: number[]
  stops?: [number | null, Rgba, string][]
  how?: 'interpolated' | 'discrete' | 'exact'
  range?: [number, number]
  azimuth?: number
  altitude?: number
  zFactor?: number
  filters?: Record<string, number | boolean>
}
export type RasterInfo = {
  key?: string
  extent: [number, number, number, number]
  extent4326: [number, number][] | null
  width: number
  height: number
  tiles?: string
  bands: { type?: string; nodata?: number | null; scale?: number; offset?: number }[]
}
/** One layer as Python describes it. Only what changed is there, except in the first message about it. */
export type QgisLayerNews = {
  id: string
  removed?: boolean
  name?: string
  kind?: string
  opacity?: number
  source?: string
  provider?: string
  scales?: [number, number]
  style?: VectorLook | RasterLook | null
  data?: FeatureCollection
  selected?: (number | string)[]
  raster?: RasterInfo
}
export type QgisLayerOrder = { id: string; visible: boolean }[]
type Kept = QgisLayerNews & { drawn: string[]; sources: string[]; pictures: string[]; visible: boolean; turn: number }

export interface MapHostOptions {
  map: MapLibreMap
  /** Reads a window of a raster's band, for the layers Python opened. */
  readRaster?(
    key: string,
    band: number,
    x: number,
    y: number,
    w: number,
    h: number,
  ): Promise<ArrayLike<number>> | ArrayLike<number>
  /** Makes a second map for a plugin's own map canvas (a preview in a dialog). Without it such a canvas stays empty. */
  createMap?(container: HTMLElement): MapLibreMap
  /** Python layers are drawn below this map layer, such as the basemap's labels. */
  beforeId?: string
  /** The font stack of the map's glyphs, for labels. */
  font?: string[]
}

const lines = (g: Geometry): Position[][] =>
  g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' || g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : g.type === 'GeometryCollection' ? g.geometries.flatMap(lines) : [] // prettier-ignore
function middle(ring: Position[]): Position {
  let [area, x, y] = [0, 0, 0]
  const [ox, oy] = ring[0]
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay, bx, by] = [ring[i - 1][0] - ox, ring[i - 1][1] - oy, ring[i][0] - ox, ring[i][1] - oy]
    const cross = ax * by - bx * ay
    ;[area, x, y] = [area + cross, x + (ax + bx) * cross, y + (ay + by) * cross]
  }
  return area ? [ox + x / (3 * area), oy + y / (3 * area)] : ring[0]
}
/** Where a symbol that isn't drawn along the whole shape goes: points with the direction of the line there. */
function spots(g: Geometry, where: string): { at: Position; turn: number }[] {
  const turnAt = (a: Position, b: Position) => {
    const [p, q] = [toMercator(a[0], a[1]), toMercator(b[0], b[1])]
    return (Math.atan2(p[1] - q[1], q[0] - p[0]) * 180) / Math.PI
  }
  if (where === 'inside') {
    const polygons = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
    if (!polygons.length) return []
    const big = polygons.reduce((a, b) => (b[0].length > a[0].length ? b : a))
    return [{ at: middle(big[0]), turn: 0 }]
  }
  return lines(g).flatMap((line) => {
    if (line.length < 2) return []
    const n = line.length - 1
    if (where === 'first') return [{ at: line[0], turn: turnAt(line[0], line[1]) }]
    if (where === 'last') return [{ at: line[n], turn: turnAt(line[n - 1], line[n]) }]
    if (where === 'vertex')
      return line.map((at, i) => ({ at, turn: turnAt(line[Math.max(0, i - 1)], line[Math.min(n, Math.max(1, i))]) }))
    if (where === 'middle')
      return line
        .slice(1)
        .map((b, i) => ({ at: [(line[i][0] + b[0]) / 2, (line[i][1] + b[1]) / 2], turn: turnAt(line[i], b) }))
    // The middle of the whole line.
    const k = Math.cos((line[0][1] * Math.PI) / 180)
    const long = line.slice(1).map((b, i) => Math.hypot((b[0] - line[i][0]) * k, b[1] - line[i][1]))
    let left = long.reduce((a, b) => a + b, 0) / 2
    let i = 0
    while (i < n - 1 && left > long[i]) left -= long[i++]
    const t = long[i] ? left / long[i] : 0
    const [a, b] = [line[i], line[i + 1]]
    return [{ at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], turn: turnAt(a, b) }]
  })
}

export function createMapHost({ map, readRaster, createMap, beforeId, font }: MapHostOptions) {
  const layers = new Map<string, Kept>()
  let order: QgisLayerOrder = []
  const undo: (() => void)[] = []
  let usable = false
  /** Once the map's style is there. Later a map calls it "not loaded" while any layer's data comes in, which is no reason to wait. */
  const ready = () =>
    new Promise<void>((done) => {
      const events = ['styledata', 'sourcedata', 'idle'] as const
      const look = () => {
        usable ||= !!map.isStyleLoaded()
        if (!usable) return
        for (const e of events) map.off(e, look)
        done()
      }
      for (const e of events) map.on(e, look)
      look()
    })

  // Styling: one map layer for each drawing step of the symbols, its values chosen by the feature's symbol number.
  const pick = (values: (string | number)[]): ExpressionSpecification | string | number =>
    values.every((v) => v === values[0])
      ? values[0]
      : (['match', ['get', 's'], ...values.slice(0, -1).flatMap((v, i) => [i, v]), values[values.length - 1]] as never)
  /** Sizes in pixels; negative ones are metres on the ground, which grow with the map. */
  const size = (values: number[], lat: number) => {
    if (values.every((v) => v >= 0)) return pick(values)
    const at = (zoom: number) =>
      pick(values.map((v) => (v >= 0 ? v : ((-v / Math.cos((lat * Math.PI) / 180)) * 512 * 2 ** zoom) / WORLD)))
    return ['interpolate', ['exponential', 2], ['zoom'], 0, at(0), 24, at(24)] as unknown as ExpressionSpecification
  }
  const pictureOf = (kept: Kept, name: string, make: () => Picture) => {
    const id = `qgis-picture-${name}`
    if (!map.hasImage(id)) map.addImage(id, make() as never, { pixelRatio: 2 })
    kept.pictures.push(id)
    return id
  }

  function undraw(kept: Kept) {
    for (const id of kept.drawn) if (map.getLayer(id)) map.removeLayer(id)
    for (const id of kept.sources) if (map.getSource(id)) map.removeSource(id)
    kept.drawn = []
    kept.sources = []
  }
  /** Under everything that is above it in QGIS's order. */
  const below = (id: string) => {
    const at = order.findIndex((o) => o.id === id)
    for (let i = at - 1; i >= 0; i--) {
      const first = layers.get(order[i].id)?.drawn.find((l) => map.getLayer(l))
      if (first) return first
    }
    return beforeId && map.getLayer(beforeId) ? beforeId : undefined
  }
  const add = (kept: Kept, spec: Omit<LayerSpecification, 'id'> & Record<string, unknown>) => {
    const id = `qgis-${kept.id}-${kept.drawn.length}`
    const layout = { ...((spec.layout as object) ?? {}), visibility: kept.visible ? 'visible' : 'none' }
    const zooms = kept.scales ? { maxzoom: zoomFor(kept.scales[1]), minzoom: zoomFor(kept.scales[0]) } : {}
    map.addLayer({ ...spec, ...zooms, id, layout } as unknown as LayerSpecification, below(kept.id))
    kept.drawn.push(id)
  }
  const zoomFor = (scale: number) => {
    if (!scale) return undefined
    const lat = map.getCenter().lat
    return inside(Math.log2((WORLD * Math.cos((lat * Math.PI) / 180) * 96) / 0.0254 / 512 / scale), 0, 24)
  }
  const inside = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

  function drawVector(kept: Kept) {
    const look = kept.style as VectorLook
    const rows = kept.data?.features ?? []
    const source = `qgis-${kept.id}`
    const symbols = look.symbols
    const using = (id: unknown): number[] => (look.use ? (look.use[String(id)] ?? []) : [0])
    const plain: Feature[] = []
    for (const f of rows)
      if (f.geometry)
        for (const s of using(f.id)) plain.push({ type: 'Feature', geometry: f.geometry, properties: { s, id: f.id } })
    const addSource = (id: string, features: Feature[]) => {
      map.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features }, tolerance: 0.2 })
      kept.sources.push(id)
    }
    addSource(source, plain)
    const first = plain.find((f) => f.geometry)?.geometry
    const lat = first
      ? (JSON.stringify(first)
          .match(/-?\d+(\.\d+)?(e-?\d+)?/g)
          ?.map(Number)[1] ?? 0)
      : 0
    const opacity = kept.opacity ?? 1

    if (look.heatmap) {
      const h = look.heatmap
      const color = h.colors.flatMap((c, i) => [i / 10, css(i ? c : [c[0], c[1], c[2], 0])])
      add(kept, { type: 'heatmap', source, paint: { 'heatmap-radius': h.radius || 20, 'heatmap-opacity': opacity, 'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], ...color] } } as never) // prettier-ignore
    }

    type Slot = { kind: string; steps: (Step | null)[]; spot?: string }
    const slots = new Map<string, Slot>()
    const slot = (key: string, kind: string, spot?: string) => {
      if (!slots.has(key)) slots.set(key, { kind, steps: symbols.map(() => null), spot })
      return slots.get(key)!
    }
    // Steps at the same place in their symbols that need the same kind of map layer share one.
    const depth = Math.max(0, ...symbols.map((s) => s.length))
    for (let k = 0; k < depth; k++)
      symbols.forEach((steps, s) => {
        const step = steps[k]
        if (!step) return
        const kind = (st: Step, n: string, spot?: string) => {
          if (st.draw === 'marker') {
            const round = st.shape === 'circle' && !st.image && !st.text && !(st.offset as number[]).some(Boolean)
            slot(`${n}|${round ? 'circle' : 'icon'}|${spot}`, round ? 'circle' : 'icon', spot).steps[s] = st
          } else if (st.draw === 'line') slot(`${n}|line|${st.dash}|${st.cap}`, 'line').steps[s] = st
          else if (st.draw === 'fill') {
            slot(`${n}|${st.pattern ? 'pattern' : 'fill'}`, st.pattern ? 'pattern' : 'fill').steps[s] = st
            if (st.strokeWidth) slot(`${n}|edge|${st.dash}`, 'line').steps[s] = { ...st, color: st.stroke, width: st.strokeWidth, cap: 'butt', join: 'bevel', offset: 0 } // prettier-ignore
          } else if (st.draw === 'hatch') slot(`${n}|pattern`, 'pattern').steps[s] = st
          else if (st.draw === 'centre')
            (st.marks as Step[]).forEach((m, i) => kind({ ...m, opacity: m.opacity * st.opacity }, `${n}.${i}`, 'inside'))
          else if (st.draw === 'along' && st.where !== 'interval')
            (st.marks as Step[]).forEach((m, i) => kind({ ...m, rotate: st.rotate }, `${n}.${i}`, st.where as string))
          else if (st.draw === 'along')
            (st.marks as Step[]).forEach((m, i) => (slot(`${n}.${i}|along|${Math.round(Math.abs(st.interval as number))}`, 'along').steps[s] = { ...m, interval: st.interval, rotate: st.rotate })) // prettier-ignore
        }
        kind(step, String(k))
      })

    for (const { kind, steps, spot } of slots.values()) {
      const all = <T extends string | number>(of: (s: Step) => T, none: T) => pick(steps.map((s) => (s ? of(s) : none)))
      const px = (of: (s: Step) => number) => size(steps.map((s) => (s ? of(s) : 0)), lat) // prettier-ignore
      const has = steps.flatMap((s, i) => (s ? [i] : []))
      const filter = (
        has.length === steps.length ? undefined : ['in', ['get', 's'], ['literal', has]]
      ) as FilterSpecification
      const color = (name: string) => all((s) => css((s[name] as Rgba) ?? [0, 0, 0, 0]), 'rgba(0, 0, 0, 0)')
      const seen = all((s) => s.opacity * opacity, 0)
      let from = source
      if (spot) {
        from = `${source}-${kept.sources.length}`
        addSource(from, plain.flatMap((f) => spots(f.geometry, spot).map(({ at, turn }) => ({ ...f, geometry: { type: 'Point' as const, coordinates: at }, properties: { ...f.properties, turn } })))) // prettier-ignore
      }
      const base = { source: from, ...(filter ? { filter } : {}) }
      const mark = (s: Step) => {
        const m = { shape: s.shape, size: Math.abs(s.size as number) || 1, fill: s.fill, stroke: s.stroke, strokeWidth: Math.abs(s.strokeWidth as number), text: s.text, font: s.font } as Mark // prettier-ignore
        const url = s.image as string | undefined
        const id = pictureOf(kept, JSON.stringify([m, url ?? '']), () => markPicture(m))
        if (url && /^(data:|blob:)/.test(url)) {
          const picture = new Image()
          picture.onload = () => map.hasImage(id) && map.updateImage(id, markPicture(m, 2, picture) as never)
          picture.src = url
        }
        return id
      }
      const step = steps.find(Boolean)!
      if (kind === 'fill')
        add(kept, { type: 'fill', ...base, paint: { 'fill-color': color('fill'), 'fill-opacity': seen, 'fill-antialias': false } } as never) // prettier-ignore
      if (kind === 'pattern') {
        const brush = (s: Step) =>
          s.draw === 'hatch'
            ? pictureOf(kept, JSON.stringify(['hatch', s.color, s.angle, s.distance, s.width]), () =>
                hatchPicture(
                  s.color as Rgba,
                  s.angle as number,
                  Math.abs(s.distance as number),
                  Math.abs(s.width as number),
                ),
              )
            : pictureOf(kept, JSON.stringify([s.pattern, s.fill]), () =>
                brushPicture(s.pattern as string, s.fill as Rgba),
              )
        add(kept, { type: 'fill', ...base, paint: { 'fill-pattern': all(brush, ''), 'fill-opacity': seen } } as never)
      }
      if (kind === 'line') {
        const dash = (step.dash as number[] | null)?.map((d) => Math.max(0.01, d))
        add(kept, {
          type: 'line',
          ...base,
          layout: { 'line-cap': step.cap === 'square' && dash ? 'butt' : step.cap, 'line-join': all((s) => s.join as string, 'miter') }, // prettier-ignore
          paint: {
            'line-color': color('color'),
            'line-opacity': seen,
            'line-width': px((s) => s.width as number),
            'line-offset': all((s) => s.offset as number, 0),
            ...(dash ? { 'line-dasharray': dash } : {}),
          },
        } as never)
      }
      if (kind === 'circle')
        add(kept, {
          type: 'circle',
          ...base,
          paint: {
            'circle-radius': px((s) => (s.size as number) / 2),
            'circle-color': color('fill'),
            'circle-stroke-color': color('stroke'),
            'circle-stroke-width': px((s) => s.strokeWidth as number),
            'circle-opacity': seen,
            'circle-stroke-opacity': seen,
          },
        } as never)
      if (kind === 'icon' || kind === 'along')
        add(kept, {
          type: 'symbol',
          ...base,
          layout: {
            'icon-image': all(mark, ''),
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
            'icon-rotate': kind === 'icon' && step.rotate ? ['+', ['get', 'turn'], all((s) => (s.angle as number) || 0, 0)] : all((s) => (s.angle as number) || 0, 0), // prettier-ignore
            'icon-rotation-alignment': spot || kind === 'along' ? 'map' : 'viewport',
            ...(kind === 'along' ? { 'symbol-placement': 'line', 'symbol-spacing': Math.max(1, Math.abs(step.interval as number)) } : {}), // prettier-ignore
            'icon-offset': (step.offset as number[] | undefined) ?? [0, 0],
          },
          paint: { 'icon-opacity': seen },
        } as never)
    }

    if (kept.selected?.length) drawSelected(kept, source)
    if (look.labels) {
      const l = look.labels
      const line = l.line && plain.some((f) => f.geometry.type.endsWith('LineString'))
      const said = rows.filter((f) => f.geometry && l.text[String(f.id)])
      const id = `${source}-labels`
      addSource(id, said.flatMap((f): Feature[] => {
        const t = l.text[String(f.id)]
        const at = f.geometry.type.endsWith('Polygon') ? spots(f.geometry, 'inside') : line || f.geometry.type.endsWith('Point') ? [] : spots(f.geometry, 'centre').slice(0, 1) // prettier-ignore
        const shapes: Geometry[] = at.length ? at.map((a) => ({ type: 'Point', coordinates: a.at })) : [f.geometry]
        return shapes.map((geometry) => ({ type: 'Feature', geometry, properties: { t } }))
      })) // prettier-ignore
      add(kept, {
        type: 'symbol',
        source: id,
        layout: {
          'text-field': ['get', 't'],
          'text-size': Math.abs(l.size) || 12,
          'text-allow-overlap': l.all,
          'symbol-placement': line ? 'line' : 'point',
          'text-offset': [l.offset[0] / (l.size || 12), l.offset[1] / (l.size || 12)],
          ...(font ? { 'text-font': font } : {}),
        },
        paint: {
          'text-color': css(l.color),
          'text-opacity': opacity,
          ...(l.halo ? { 'text-halo-color': css(l.halo), 'text-halo-width': Math.abs(l.haloWidth) } : {}),
        },
      } as never)
    }
  }

  /** QGIS's yellow over the selected features. */
  function drawSelected(kept: Kept, source: string) {
    const picked = ['in', ['get', 'id'], ['literal', kept.selected!]] as unknown as FilterSpecification
    const of = (kind: string) => ['all', picked, ['==', ['geometry-type'], kind]] as unknown as FilterSpecification
    add(kept, {
      type: 'fill',
      source,
      filter: of('Polygon'),
      paint: { 'fill-color': '#ffff00', 'fill-opacity': 0.6 },
    } as never)
    add(kept, { type: 'line', source, filter: ['all', picked, ['!=', ['geometry-type'], 'Point']], paint: { 'line-color': '#e6e600', 'line-width': 2.5 } } as never) // prettier-ignore
    add(kept, { type: 'circle', source, filter: of('Point'), paint: { 'circle-color': '#ffff00', 'circle-radius': 5, 'circle-stroke-color': '#232323', 'circle-stroke-width': 1 } } as never) // prettier-ignore
  }

  async function drawRaster(kept: Kept) {
    const info = kept.raster
    if (!info) return
    const source = `qgis-${kept.id}`
    const opacity = (kept.opacity ?? 1) * ((kept.style as RasterLook | null)?.opacity ?? 1)
    if (info.tiles) {
      const p = new URLSearchParams(info.tiles)
      map.addSource(source, { type: 'raster', tiles: [decodeURIComponent(p.get('url') ?? '')], tileSize: 256, minzoom: Number(p.get('zmin') ?? 0), maxzoom: Number(p.get('zmax') ?? 18) }) // prettier-ignore
    } else {
      if (!info.extent4326 || !info.key || !readRaster) return
      const turn = ++kept.turn
      const picture = await rasterPicture(info, kept.style as RasterLook, readRaster.bind(null, info.key))
      if (turn !== kept.turn || !layers.has(kept.id)) return
      undraw(kept)
      map.addSource(source, { type: 'image', url: picture, coordinates: info.extent4326 as never })
    }
    kept.sources.push(source)
    add(kept, { type: 'raster', source, paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0, 'raster-resampling': 'nearest' } } as never) // prettier-ignore
  }

  const draw = (kept: Kept) => {
    if (kept.kind === 'raster') {
      if (kept.raster?.tiles) undraw(kept)
      void drawRaster(kept)
      return
    }
    undraw(kept)
    if (kept.data && kept.style) drawVector(kept)
  }

  type News = { layers: QgisLayerNews[]; order: QgisLayerOrder }
  let shown: Promise<unknown> = Promise.resolve()
  /** One message after the other: each says only what changed. */
  const show = (news: News) => (shown = shown.then(ready).then(() => apply(news)).catch((e) => console.error(e))) // prettier-ignore
  function apply(news: News) {
    order = news.order
    const visible = new Map(order.map((o) => [o.id, o.visible]))
    const again = new Set<Kept>()
    for (const n of news.layers) {
      const old = layers.get(n.id)
      if (n.removed) {
        if (old) undraw(old)
        layers.delete(n.id)
        continue
      }
      const kept: Kept = Object.assign(
        old ?? { id: n.id, drawn: [], sources: [], pictures: [], visible: true, turn: 0 },
        n,
      )
      if (!n.scales) delete kept.scales
      layers.set(n.id, kept)
      again.add(kept)
    }
    // From the bottom up, so each can be put under the one above it once that is drawn.
    for (const o of [...order].reverse()) {
      const kept = layers.get(o.id)
      if (!kept) continue
      kept.visible = visible.get(o.id) ?? false
      if (again.has(kept)) draw(kept)
      else
        for (const id of kept.drawn)
          if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', kept.visible ? 'visible' : 'none')
    }
    for (const o of [...order].reverse())
      for (const id of layers.get(o.id)?.drawn ?? []) if (map.getLayer(id)) map.moveLayer(id, beforeId && map.getLayer(beforeId) ? beforeId : undefined) // prettier-ignore
  }

  // The view

  const viewOf = (m: MapLibreMap): QgisView => {
    const c = m.getCenter()
    const [x, y] = toMercator(c.lng, c.lat)
    const box = m.getContainer()
    return { x, y, unit: WORLD / (512 * 2 ** m.getZoom()), width: box.clientWidth, height: box.clientHeight, bearing: m.getBearing() } // prettier-ignore
  }
  function openMap(el: HTMLElement, main: boolean, told: PyCall) {
    const own = main ? map : createMap?.(el)
    // Without a map of its own a second canvas draws nothing, but still knows where it looks.
    let nothing = { x: 0, y: 0, unit: 1, width: el.clientWidth || 300, height: el.clientHeight || 200, bearing: 0 }
    if (!own)
      return {
        view: () => JSON.stringify(nothing),
        setView: (text: string) => {
          nothing = { ...nothing, ...JSON.parse(text), width: el.clientWidth || 300, height: el.clientHeight || 200 }
        },
        show: () => {},
        picture: async () => new Uint8Array(),
      }
    if (main) {
      Object.assign(el.style, { position: 'absolute', inset: '0', zIndex: '1', pointerEvents: 'none' })
      own.getCanvasContainer().after(el)
      undo.push(() => el.remove())
    }
    const tell = (kind: string) => () => void call(told, kind, JSON.stringify(viewOf(own)))
    const pointer = (e: { point: { x: number; y: number } }) => void call(told, 'pointer', JSON.stringify([e.point.x, e.point.y])) // prettier-ignore
    const [moving, done] = [tell('view'), tell('done')]
    own.on('move', moving)
    own.on('moveend', done)
    own.on('resize', done)
    own.on('mousemove', pointer)
    undo.push(() => {
      own.off('move', moving)
      own.off('moveend', done)
      own.off('resize', done)
      own.off('mousemove', pointer)
      if (!main) own.remove()
    })
    return {
      view: () => JSON.stringify(viewOf(own)),
      setView(text: string) {
        const v = JSON.parse(text) as QgisView
        own.jumpTo({ center: fromMercator(v.x, v.y), zoom: Math.log2(WORLD / 512 / v.unit), bearing: v.bearing ?? own.getBearing(), pitch: 0 }) // prettier-ignore
      },
      show: () => {},
      async picture() {
        await new Promise<void>((r) => {
          void own.once('render', () => r())
          own.triggerRepaint()
        })
        const blob = await new Promise<Blob | null>((r) => own.getCanvas().toBlob(r))
        return new Uint8Array(blob ? await blob.arrayBuffer() : [])
      },
    }
  }

  return {
    openMap,
    layers: (news: { layers: QgisLayerNews[]; order: QgisLayerOrder }) => void show(news).catch((e) => console.error(e)), // prettier-ignore
    /** What Python has put on the map, bottom first, with the map layers and sources each one uses. */
    drawn: () => [...order].reverse().flatMap((o) => (layers.has(o.id) ? [layers.get(o.id)!] : [])),
    close() {
      undo.forEach((fn) => fn())
      layers.forEach(undraw)
      layers.clear()
    },
    /** For tests: the source's features as the map has them. */
    source: (id: string) => map.getSource(id) as GeoJSONSource | ImageSource | undefined,
  }
}
export type QgisMapHost = ReturnType<typeof createMapHost>

/** A raster as a picture, coloured as its QGIS renderer says; at most 2048 cells a side. */
export async function rasterPicture(
  info: RasterInfo,
  look: RasterLook | null,
  read: (band: number, x: number, y: number, w: number, h: number) => Promise<ArrayLike<number>> | ArrayLike<number>,
): Promise<string> {
  const step = Math.max(1, Math.ceil(Math.max(info.width, info.height) / 2048))
  const [w, h] = [Math.ceil(info.width / step), Math.ceil(info.height / step)]
  const pixels = new Uint8ClampedArray(w * h * 4)
  await colourRaster(info, look, read, step, pixels, w, h)
  const canvas = document.createElement('canvas')
  Object.assign(canvas, { width: w, height: h })
  canvas.getContext('2d')!.putImageData(new ImageData(pixels, w, h), 0, 0)
  return canvas.toDataURL()
}

export async function colourRaster(
  info: RasterInfo,
  look: RasterLook | null,
  read: (band: number, x: number, y: number, w: number, h: number) => Promise<ArrayLike<number>> | ArrayLike<number>,
  step: number,
  out: Uint8ClampedArray,
  w: number,
  h: number,
) {
  const thin = async (band: number) => {
    const cells = new Float64Array(w * h).fill(NaN)
    const { nodata, scale = 1, offset = 0 } = info.bands[band - 1] ?? {}
    const tall = Math.max(step, Math.floor(1_000_000 / info.width / step) * step)
    for (let y = 0; y < info.height; y += tall) {
      const rows = Math.min(tall, info.height - y)
      const part = await read(band, 0, y, info.width, rows)
      for (let r = 0; r < rows; r += step)
        for (let c = 0; c < info.width; c += step) {
          const v = part[r * info.width + c]
          if (v !== nodata && Number.isFinite(v)) cells[((y + r) / step) * w + c / step] = v * scale + offset
        }
    }
    return cells
  }
  const spread = (v: Float64Array): [number, number] => {
    let [lo, hi] = [Infinity, -Infinity]
    for (const x of v) if (x < lo) lo = x; // prettier-ignore
    for (const x of v) if (x > hi) hi = x; // prettier-ignore
    return hi > lo ? [lo, hi] : [lo, lo + 1]
  }
  const rgb =
    look?.bands?.filter((b) => b > 0 && b <= info.bands.length) ?? (!look && info.bands.length >= 3 ? [1, 2, 3] : [])
  if (rgb.length >= 3) {
    for (let k = 0; k < 3; k++) {
      const v = await thin(rgb[k])
      const bytes = /^(u?int8|byte)$/i.test(info.bands[rgb[k] - 1].type ?? '')
      const [lo, hi] = bytes ? [0, 255] : spread(v)
      for (let i = 0; i < v.length; i++) {
        if (Number.isNaN(v[i])) continue
        out[i * 4 + k] = ((v[i] - lo) / (hi - lo)) * 255
        if (k === 0) out[i * 4 + 3] = 255
      }
    }
    return
  }
  const v = await thin(look?.band && look.band > 0 ? look.band : 1)
  const stops = look?.stops ?? []
  const [lo, hi] = look?.range ?? spread(v)
  const cell = (info.extent[2] - info.extent[0]) / info.width || 1
  for (let i = 0; i < v.length; i++) {
    if (Number.isNaN(v[i])) continue
    let c: Rgba | null = null
    if (look?.renderer === 'hillshade') {
      const [x, y] = [i % w, Math.floor(i / w)]
      const at = (dx: number, dy: number) => {
        const q = v[Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))]
        return Number.isNaN(q) ? v[i] : q
      }
      const z = (look.zFactor ?? 1) / (8 * cell * step)
      const dx = (at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1)) * z
      const dy = (at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1)) * z
      const [az, alt] = [((look.azimuth ?? 315) * Math.PI) / 180, ((look.altitude ?? 45) * Math.PI) / 180]
      const lit =
        (Math.sin(alt) + Math.cos(alt) * (-dx * Math.sin(az) + dy * Math.cos(az))) / Math.sqrt(1 + dx * dx + dy * dy)
      const g = Math.max(0, lit) * 255
      c = [g, g, g, 1]
    } else if (stops.length) {
      if (look?.how === 'exact') c = stops.find((s) => s[0] !== null && Math.abs(s[0] - v[i]) < 1e-9)?.[1] ?? null
      else if (look?.how === 'discrete') c = stops.find((s) => s[0] === null || v[i] <= s[0])?.[1] ?? null
      else {
        const k = stops.findIndex((s) => s[0] === null || v[i] <= s[0])
        if (k <= 0) c = (k === 0 ? stops[0] : stops[stops.length - 1])[1]
        else {
          const [a, b] = [stops[k - 1], stops[k]]
          const t = b[0] === null || a[0] === null || b[0] === a[0] ? 0 : (v[i] - a[0]) / (b[0] - a[0])
          c = a[1].map((p, n) => p + (b[1][n] - p) * t) as Rgba
        }
      }
    } else {
      const g = ((v[i] - lo) / (hi - lo || 1)) * 255
      c = [g, g, g, 1]
    }
    if (c) out.set([c[0], c[1], c[2], c[3] * 255], i * 4)
  }
}
