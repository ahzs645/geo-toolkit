import { useMemo } from 'react'
import { surroundMask } from '../calculations/corridor-geometry.js'
import { MapFillLayer } from './layers/fill.js'
import { MapLineLayer } from './layers/line.js'

export interface MapSpotlightProps {
  /** The area that stays lit, as a closed ring. */
  ring: readonly (readonly [number, number])[]
  /** What the rest of the map is covered with. Default near-black. */
  shade?: string
  /** 0 to 1. Default 0.62. */
  shadeOpacity?: number
  /** The boundary's colour, drawn as a bright line in a soft glow. */
  edge?: string
  /** Dash the boundary instead of lighting it. */
  dashed?: boolean
  layerOrder?: number
}

/** Dims everything outside one area and lights its boundary, so the eye stays on the site. It takes no clicks. */
export function MapSpotlight({
  ring,
  shade = '#05070a',
  shadeOpacity = 0.62,
  edge = '#ffffff',
  dashed = false,
  layerOrder,
}: MapSpotlightProps) {
  const { mask, border } = useMemo(() => {
    const line: GeoJSON.Feature = {
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: ring.map(([lng, lat]) => [lng, lat]) },
    }
    return {
      mask: { type: 'FeatureCollection' as const, features: [surroundMask(ring)] },
      border: { type: 'FeatureCollection' as const, features: [line] },
    }
  }, [ring])
  return (
    <>
      <MapFillLayer
        data={mask}
        sourceKey="spotlight-mask"
        fillColor={shade}
        fillOpacity={shadeOpacity}
        lineWidth={0}
        interactive={false}
        layerOrder={layerOrder}
      />
      {!dashed && (
        <MapLineLayer
          data={border}
          sourceKey="spotlight-edge"
          color={edge}
          width={9}
          blur={8}
          opacity={0.28}
          interactive={false}
          layerOrder={layerOrder}
        />
      )}
      <MapLineLayer
        // The dash pattern is fixed when the layer is made.
        key={dashed ? 'dashed' : 'lit'}
        data={border}
        sourceKey="spotlight-edge"
        color={edge}
        width={dashed ? 1.1 : 1.5}
        opacity={dashed ? 0.6 : 0.85}
        dashArray={dashed ? [3, 3] : undefined}
        interactive={false}
        layerOrder={layerOrder}
      />
    </>
  )
}
