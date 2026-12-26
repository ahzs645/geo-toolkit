import type { Feature, FeatureCollection, Position } from 'geojson'
import type { ExpressionSpecification } from 'maplibre-gl'
import { useMemo } from 'react'
import { MapSymbolLayer, type MapSymbolAnchor, type MapSymbolLayerProps } from './layers/symbol.js'
import { planeStretch, type TextAlign, type TextRaise } from './text-box.js'

/** A text that belongs to the ground: it grows and turns with the map, as annotation does. */
export type MapText = {
  id?: string | number
  at: Position
  text: string
  /** The size of its letters, in metres on the ground. */
  size: number
  /** Degrees counter-clockwise from the east. */
  angle?: number
  align?: TextAlign
  raise?: TextRaise
  color: string
  /** 0 to 1. */
  opacity?: number
  /** Font stack, as `MapSymbolLayer` takes it. */
  font: readonly string[]
  /** `width` in shares of the letters' size. */
  halo?: { color: string; width: number }
}

const anchors: Record<TextRaise, Record<TextAlign, MapSymbolAnchor>> = {
  top: { left: 'top-left', center: 'top', right: 'top-right' },
  center: { left: 'left', center: 'center', right: 'right' },
  bottom: { left: 'bottom-left', center: 'bottom', right: 'bottom-right' },
}
const circumference = 2 * Math.PI * 6378137
/** Pixels at zoom 0 for a length on the ground. */
const atZoom0 = (metres: number, lat: number) => (metres * planeStretch(lat) * 512) / circumference
/** Doubles with each zoom level, up to the most that a map can draw. */
const grown = (field: string, most: number) =>
  ['interpolate', ['exponential', 2], ['zoom'], ...Array.from({ length: 25 }, (_, zoom) => [zoom, ['min', most, ['*', ['get', field], 2 ** zoom]]]).flat()] as unknown as ExpressionSpecification // prettier-ignore

/** Texts that keep their place and size on the ground. None is left out for another. Click-through. */
export function MapTextLayer({
  texts,
  ...rest
}: { texts: readonly MapText[] } & Pick<
  MapSymbolLayerProps,
  'sourceKey' | 'layerOrder' | 'visible' | 'minZoom' | 'maxZoom'
> & { strength?: number }) {
  const { strength = 1, ...props } = rest
  const { data, fonts } = useMemo(() => {
    const fonts: string[][] = []
    const known = new Map<string, number>()
    const features = texts.map((t): Feature => {
      const key = t.font.join()
      if (!known.has(key)) known.set(key, fonts.push([...t.font]) - 1)
      const size = atZoom0(t.size, t.at[1])
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: t.at },
        properties: {
          ...(t.id !== undefined && { id: t.id }),
          text: t.text, size, turn: -(t.angle ?? 0), anchor: anchors[t.raise ?? 'center'][t.align ?? 'center'],
          color: t.color, opacity: t.opacity ?? 1, font: known.get(key), halo: t.halo?.color ?? '#ffffff', wide: size * (t.halo?.width ?? 0),
        },
      } // prettier-ignore
    })
    return { data: { type: 'FeatureCollection', features } satisfies FeatureCollection, fonts }
  }, [texts])
  if (!texts.length) return null
  const get = (name: string) => ['get', name] as unknown as ExpressionSpecification
  const font = fonts.length > 1
    ? (['match', ['get', 'font'], ...fonts.slice(1).flatMap((stack, i) => [i + 1, ['literal', stack]]), ['literal', fonts[0]]] as unknown as ExpressionSpecification)
    : fonts[0] // prettier-ignore
  return (
    <MapSymbolLayer
      {...props} data={data} text={get('text')} font={font} textSize={grown('size', 255)} textAnchor={get('anchor')} textRotate={get('turn')}
      textColor={get('color')} textOpacity={['*', strength, ['get', 'opacity']] as unknown as ExpressionSpecification}
      haloColor={get('halo')} haloWidth={texts.some((t) => t.halo) ? grown('wide', 20) : 0} textMaxWidth={1000} withMap allowOverlap
    />
  ) // prettier-ignore
}
