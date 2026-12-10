import type * as MapLibreGL from 'maplibre-gl'

import { MapTerrain, type MapTerrainProps } from '../../map/layers/terrain.js'

/**
 * A sky for an eye-level view. From eye level the top half of the frame is sky; without one the horizon ends in a hard
 * edge against the page background. The ground gets no fog (`fog-ground-blend: 1` puts its start at the horizon):
 * MapLibre places terrain fog from the camera's height above sea level, so at an eye a few metres above a lake or the
 * sea it began tens of metres out and turned every hillside the fog colour. Distance haze, if wanted, is the
 * application's to drape.
 */
export const EYE_LEVEL_SKY: MapLibreGL.SkySpecification = {
  'sky-color': '#8ab4dd',
  'horizon-color': '#dce9f5',
  'fog-color': '#e6eef5',
  'horizon-fog-blend': 0.6,
  'fog-ground-blend': 1,
  'sky-horizon-blend': 0.8,
}

export type EyeLevelTerrainProps = Omit<MapTerrainProps, 'reliefOnly' | 'terrainOnly'> & {
  /** Elevation tiles: the application's own tile address, zoom limit and attribution. */
  dem: MapTerrainProps['dem']
}

/**
 * 3D terrain (and, unless `hillshade={false}`, relief shading) for an eye-level map, from elevation tiles the
 * application supplies, under `EYE_LEVEL_SKY` unless given another `sky`. It is `MapTerrain` with those defaults:
 * mount it inside the eye map (`terrain` defaults to on) to raise the ground the camera stands on. The camera reads its
 * ground from the map's terrain only when it is given no `ElevationSource`; give it the same tiles decoded
 * (`/terrain`'s `loadElevationGrid`) so what is drawn and what the eye stands on agree.
 */
export function EyeLevelTerrain({ terrain = true, sky = EYE_LEVEL_SKY, ...props }: EyeLevelTerrainProps) {
  return <MapTerrain {...props} terrain={terrain} sky={sky} />
}
