import { annualPeakFrequency } from '@pgmaps/geo-toolkit/hydrology-analysis'
import { useState } from 'react'
import { parseHydrologyGeoJSON, type HydrologyFeature } from '@pgmaps/geo-toolkit/hydrology'
import { Map, HydrologyLayer } from '@pgmaps/geo-toolkit/map'
import { HydrologyReadings } from '@pgmaps/geo-toolkit/ui'
import { WorkspaceProvider } from '@pgmaps/geo-toolkit/workspace'
import { styles } from './mapStyles'

const data = parseHydrologyGeoJSON({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'reach',
      properties: { name: 'Willow Brook', order: 2, lengthM: 890, gradientPct: 1.1, upstreamKm2: 3.2 },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-0.004, 0, 103],
          [0, 0, 99],
          [0.004, 0, 93],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'gauge',
      properties: { name: 'Mill Bridge', levelM: 1.07, dischargeM3s: 0, returnPeriod: 'Unrated' },
      geometry: { type: 'Point', coordinates: [0, 0] },
    },
  ],
})
const colors = ['#438661', '#126671']
const peaks = annualPeakFrequency(
  [11, 17, 19, 9, 12, 10, 16, 14, 16, 20].map((dischargeM3s, i) => ({ year: 2000 + i, dischargeM3s })),
  [5],
)
const gaugeColor = () => '#3e51bb'

export function HydrologyExperience() {
  const [selected, select] = useState<HydrologyFeature | null>(null)
  const [arrows, setArrows] = useState(true)
  return (
    <main>
      <h1>Willow Bay streams</h1>
      <p>Fictional data. Pick the stream or the station at its centre.</p>
      <button onClick={() => setArrows(!arrows)} aria-pressed={arrows}>
        Flow arrows
      </button>
      <WorkspaceProvider>
        <div style={{ height: 320, position: 'relative' }}>
          <Map center={[0, 0]} zoom={16} styles={styles} controls={null}>
            <HydrologyLayer
              {...data}
              orderColors={colors}
              unknownColor="#64748b"
              gaugeColor={gaugeColor}
              arrows={arrows}
              selected={selected}
              onSelect={select}
            />
          </Map>
        </div>
        {selected && (
          <section style={{ maxWidth: 320 }}>
            <h2>{selected.properties.name}</h2>
            <HydrologyReadings feature={selected} gaugeColor={gaugeColor()} />
          </section>
        )}
        <p>Example 5-year peak from a short synthetic series · {peaks.estimates[0].dischargeM3s.toFixed(1)} m³/s</p>
      </WorkspaceProvider>
    </main>
  )
}
