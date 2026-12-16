import { useState } from 'react'
import { Map, MapCircleLayer, MapFillLayer, MapPolygonLabels, type MapRef } from '@pgmaps/geo-toolkit/map'
import { SearchableSelectField, Button } from '@pgmaps/geo-toolkit/ui'
import { SelectableBarChart } from '@pgmaps/geo-toolkit/visualizations/react'
import { WorkspaceProvider } from '@pgmaps/geo-toolkit/workspace'
import { styles } from './mapStyles'

const districts = [
  { id: 'east', label: 'East', color: '#187e79', value: 24 },
  { id: 'west', label: 'West', color: '#b55729', value: 0 },
  { id: 'south', label: 'South', color: '#2563eb', value: null },
]
const parks = [
  { id: 'oak', label: 'Oak', detail: 'Meadow', district: 'east', x: 0 },
  { id: 'ash', label: 'Ash', detail: 'Orchard', district: 'east', x: 0.12 },
  { id: 'fir', label: 'Fir', detail: 'Trails', district: 'west', x: -0.12 },
  { id: 'elm', label: 'Elm', detail: 'Wetland', district: 'south', x: -0.24 },
]
const dots: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: parks.map((properties) => ({
    type: 'Feature',
    properties,
    geometry: { type: 'Point', coordinates: [properties.x, 0] },
  })),
}
const polygons: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: parks.map((properties) => {
    const { x } = properties
    return {
      type: 'Feature',
      properties,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [x - 0.04, -0.04],
            [x + 0.04, -0.04],
            [x + 0.04, 0.04],
            [x - 0.04, 0.04],
            [x - 0.04, -0.04],
          ],
        ],
      },
    }
  }),
}

export function DashboardExperience() {
  const [map, setMap] = useState<MapRef | null>(null)
  const [district, setDistrict] = useState<string | null>(null)
  const [park, setPark] = useState<string | null>(null)
  const [picked, setPicked] = useState('')
  const options = parks.filter((p) => !district || p.district === district)
  const shown = options.filter((p) => !park || p.id === park)
  const filter = ['in', ['get', 'id'], ['literal', shown.map((p) => p.id)]]
  function changeDistrict(id: string | null) {
    setDistrict(id)
    setPark(null)
  }

  return (
    <main>
      <WorkspaceProvider>
        <div style={{ display: 'grid', gap: 16, padding: 16 }}>
          <h1 style={{ fontSize: 22 }}>Park visits by district</h1>
          <SelectableBarChart
            label="Visits"
            items={districts}
            selectedId={district}
            onSelectionChange={changeDistrict}
          />
          <SearchableSelectField
            label="District"
            allLabel="All districts"
            options={districts}
            value={district}
            onValueChange={changeDistrict}
          />
          <SearchableSelectField
            label="Park"
            allLabel="All parks"
            options={options}
            value={park}
            onValueChange={setPark}
          />
          <div>
            <Button onClick={() => map?.jumpTo({ zoom: 7 })}>Overview</Button>
            <Button onClick={() => map?.jumpTo({ zoom: 9 })}>Detail</Button>
            <output aria-label="Picked feature">{picked}</output>
          </div>
          <div style={{ height: 280 }}>
            <Map ref={setMap} styles={styles} center={[0, 0]} zoom={7} loader="spinner">
              <MapCircleLayer
                data={dots}
                filter={filter}
                color="#187e79"
                maxZoom={9}
                selectedId={park}
                onFeatureClick={(id) => setPicked('Point ' + id)}
              />
              <MapFillLayer
                data={polygons}
                filter={filter}
                fillColor="#187e79"
                minZoom={9}
                selectedId={park}
                onFeatureClick={(id) => setPicked('Polygon ' + id)}
              />
              <MapPolygonLabels
                items={shown}
                getAnchor={(p) => [p.x, 0]}
                getId={(p) => p.id}
                getLabel={(p) => p.label}
                minZoom={9}
              />
            </Map>
          </div>
        </div>
      </WorkspaceProvider>
    </main>
  )
}
