import { useEffect, useMemo, useState } from 'react'
import { addProtocol, type StyleSpecification } from 'maplibre-gl'
import { Map, useMap } from '@pgmaps/geo-toolkit/map'
import { distanceAlongPath, horizontalFov, pathFromCoordinates } from '@pgmaps/geo-toolkit/eye-level'
import {
  EyeLevelCamera,
  EyeLevelPlanClickToMove,
  EyeLevelPlanViewer,
  MapHeadingIndicator,
  useEyeLevelPose,
} from '@pgmaps/geo-toolkit/eye-level/react'
import { worldPixelToLngLat, type ElevationSource } from '@pgmaps/geo-toolkit/terrain'

/** A fictional valley road climbing past a hill. */
const LINE: Array<[number, number]> = [
  [-122.71, 54.49],
  [-122.705, 54.495],
  [-122.703, 54.502],
  [-122.698, 54.509],
  [-122.692, 54.514],
]
const HILL = { lng: -122.69, lat: 54.5 }

/** Ground elevation, metres: a valley floor at 600 m with a 300 m hill east of the road. Made up for the example. */
function heightAt(lng: number, lat: number): number {
  const east = (lng - HILL.lng) * 111_320 * Math.cos((lat * Math.PI) / 180),
    north = (lat - HILL.lat) * 110_574
  return 600 + 300 * Math.exp(-(east * east + north * north) / (2 * 900 * 900)) + 0.004 * north
}
/** The camera stands on the same function the tiles are drawn from, so what is drawn and what it stands on agree. */
const GROUND: ElevationSource = { elevationAt: heightAt }

const PROTOCOL = 'example-dem'
/** Terrarium tiles of `heightAt`, made in the browser: the example reads nothing from the network. */
async function demTile(url: string): Promise<ArrayBuffer> {
  const [z, x, y] = url.replace(`${PROTOCOL}://`, '').split('/').map(Number)
  const size = 256
  const canvas = new OffscreenCanvas(size, size)
  const context = canvas.getContext('2d')!
  const image = context.createImageData(size, size)
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++) {
      const [lng, lat] = worldPixelToLngLat(x * size + col + 0.5, y * size + row + 0.5, z)
      const value = heightAt(lng, lat) + 32768
      const i = (row * size + col) * 4
      image.data[i] = Math.floor(value / 256)
      image.data[i + 1] = Math.floor(value) % 256
      image.data[i + 2] = Math.floor((value % 1) * 256)
      image.data[i + 3] = 255
    }
  context.putImageData(image, 0, 0)
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
}
// Registered once, before any map asks for a tile.
addProtocol(PROTOCOL, async ({ url }) => ({ data: await demTile(url) }))
const DEM = { tiles: [`${PROTOCOL}://{z}/{x}/{y}`], encoding: 'terrarium' as const, maxZoom: 14 }

const lineSource = {
  type: 'geojson' as const,
  data: { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: LINE } },
}
const planStyle: StyleSpecification = {
  version: 8,
  sources: { line: lineSource },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#e5eef0' } },
    { id: 'line', type: 'line', source: 'line', paint: { 'line-color': '#475569', 'line-width': 4 } },
  ],
}
const eyeStyle: StyleSpecification = {
  version: 8,
  sources: { line: lineSource },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#c9d8c0' } },
    { id: 'line', type: 'line', source: 'line', paint: { 'line-color': '#475569', 'line-width': 6 } },
  ],
}

/** What each map really shows, for the browser check: never the page's text. */
function MapState({ name }: { name: string }) {
  const { map, isLoaded } = useMap()
  const [state, setState] = useState({ terrain: false, zoom: 0, pitch: 0, cone: false })
  useEffect(() => {
    if (!map || !isLoaded) return
    const sample = () =>
      setState({
        terrain: Boolean(map.getTerrain()),
        zoom: map.getZoom(),
        pitch: map.getPitch(),
        cone: map.getStyle().layers.some((layer) => layer.id.startsWith('viewer-cone-fill')),
      })
    sample()
    map.on('idle', sample)
    map.on('moveend', sample)
    map.on('styledata', sample)
    return () => {
      map.off('idle', sample)
      map.off('moveend', sample)
      map.off('styledata', sample)
    }
  }, [map, isLoaded])
  return (
    <span
      hidden
      data-testid={`${name}-state`}
      data-loaded={isLoaded}
      data-terrain={state.terrain}
      data-zoom={state.zoom}
      data-pitch={state.pitch}
      data-cone={state.cone}
    />
  )
}

/** The plan's cone is as wide as the eye map's frame. */
function EyeFieldOfView({ onFov }: { onFov: (degrees: number) => void }) {
  const { map, isLoaded } = useMap()
  useEffect(() => {
    if (!map || !isLoaded) return
    const update = () => {
      const canvas = map.getCanvas()
      onFov(
        Math.round(horizontalFov(map.getVerticalFieldOfView(), canvas.clientWidth / Math.max(1, canvas.clientHeight))),
      )
    }
    update()
    map.on('resize', update)
    return () => {
      map.off('resize', update)
    }
  }, [map, isLoaded, onFov])
  return null
}

/**
 * An eye-level view paired with a plan: the eye map stands a camera on the road over terrain, the plan shows where it
 * stands and what it faces, and a click on the plan moves it along the road.
 */
export function EyeLevelExperience() {
  const path = useMemo(() => pathFromCoordinates(LINE), [])
  const { pose, onPosition } = useEyeLevelPose()
  const [playing, setPlaying] = useState(false)
  const [seek, setSeek] = useState({ distance: 0, key: 0 })
  const [fov, setFov] = useState(60)
  return (
    <main style={{ padding: 16, fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 20, margin: '0 0 8px' }}>Eye-level view</h1>
      <p style={{ margin: '0 0 12px' }}>
        A camera stands on a fictional road over made-up terrain. Click the plan to move it along the road.
      </p>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <button type="button" onClick={() => setPlaying((value) => !value)}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <output data-testid="eye-distance" data-distance={pose?.distanceMeters ?? ''}>
          {pose
            ? `${(pose.distanceMeters / 1000).toFixed(2)} km along, facing ${pose.bearing}°`
            : 'Waiting for terrain'}
        </output>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, height: 420 }}>
        <section aria-label="Plan" style={{ position: 'relative' }}>
          <Map
            styles={{ light: planStyle, dark: planStyle }}
            center={[-122.7, 54.502]}
            zoom={12.6}
            controls={null}
            attributionControl={false}
          >
            <MapState name="plan" />
            <EyeLevelPlanViewer pose={pose} fovDegrees={fov} lengthMeters={800} />
            <EyeLevelPlanClickToMove
              onMove={(point) => {
                const distance = distanceAlongPath(path, point)
                if (distance !== null) setSeek((current) => ({ distance, key: current.key + 1 }))
              }}
            />
          </Map>
        </section>
        <section aria-label="Eye-level view" style={{ position: 'relative' }}>
          <Map
            styles={{ light: eyeStyle, dark: eyeStyle }}
            center={LINE[0]}
            zoom={14}
            controls={null}
            attributionControl={false}
          >
            <MapState name="eye" />
            <EyeFieldOfView onFov={setFov} />
            <EyeLevelCamera
              coordinates={LINE}
              elevation={GROUND}
              dem={DEM}
              eyeHeightMeters={1.7}
              speedMetersPerSecond={25}
              playing={playing}
              startDistance={seek.distance}
              seekKey={seek.key}
              onPosition={onPosition}
              onReachEnd={() => setPlaying(false)}
            />
            <div style={{ position: 'absolute', top: 8, right: 8 }}>
              <MapHeadingIndicator />
            </div>
          </Map>
        </section>
      </div>
    </main>
  )
}
