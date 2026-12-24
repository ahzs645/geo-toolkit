import { useEffect, useMemo, useState } from 'react'
import type { FeatureCollection } from 'geojson'
import type { GeoJSONSource } from 'maplibre-gl'
import { Map, useMap } from '@pgmaps/geo-toolkit/map'
import { createQgisPlugins, type LayerRows, type SharedLayer } from '@pgmaps/geo-toolkit/qgis'
import { QgisPluginsPanel, useQgisProject } from '@pgmaps/geo-toolkit/qgis/react'
import { WorkspaceProvider } from '@pgmaps/geo-toolkit/workspace'
import '@pgmaps/geo-toolkit/qgis/qt.css'
import { styles } from './mapStyles'

// One for the page: it holds the plugins and where they stand.
const plugins = createQgisPlugins({ name: 'willow-bay' })

const line = (id: string, coordinates: number[][]) => ({
  type: 'Feature' as const,
  id,
  properties: { name: id },
  geometry: { type: 'LineString' as const, coordinates },
})
const start: FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    line('Harbour Road', [[-123.02, 54], [-122.98, 54.01]]),
    line('Mill Lane', [[-123.01, 53.99], [-123, 54.02]]),
  ],
} // prettier-ignore

/** Draws the page's own rows, and shares them with plugins. */
function Project({ roads, setRoads }: { roads: FeatureCollection; setRoads: (rows: FeatureCollection) => void }) {
  const { map, isLoaded } = useMap()
  const [selected, setSelected] = useState<(string | number)[]>(['Harbour Road'])
  useEffect(() => {
    if (!map || !isLoaded) return
    const source = map.getSource<GeoJSONSource>('roads')
    if (source) return void source.setData(roads)
    map.addSource('roads', { type: 'geojson', data: roads })
    map.addLayer({
      id: 'roads',
      type: 'line',
      source: 'roads',
      paint: { 'line-color': '#28604d', 'line-width': 3 },
    })
  }, [map, isLoaded, roads])
  const layers = useMemo<SharedLayer[]>(
    () => [{ name: 'Roads', selected, layer: { geojson: roads, save: setRoads } }],
    [roads, selected, setRoads],
  )
  useQgisProject(plugins, {
    map: isLoaded ? map : null,
    layers,
    active: 'Roads',
    onSelect: (_layer, ids) => setSelected(ids),
  })
  return null
}

export function PluginExperience() {
  const [roads, setRoads] = useState(start)
  const [kept, setKept] = useState<LayerRows[]>([])
  const [theme, setTheme] = useState<'light' | 'dark'>('light')
  return (
    <WorkspaceProvider theme={theme} style={{ height: 640 }}>
      <div style={{ display: 'flex', height: '100%' }}>
        <div style={{ flex: 1, position: 'relative' }}>
          <Map styles={styles} center={[-123, 54]} zoom={11} controls={null}>
            <Project roads={roads} setRoads={setRoads} />
          </Map>
        </div>
        <div className="plugin-sidebar">
          <button type="button" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
            Change theme
          </button>
          <QgisPluginsPanel plugins={plugins} onKeep={(layer) => setKept((all) => [...all, layer])} />
          <output>
            {roads.features.length} roads; kept: {kept.map((k) => `${k.name} (${k.crs})`).join(', ') || 'none'}
          </output>
        </div>
      </div>
    </WorkspaceProvider>
  )
}
