import '../../src/maplibreWorker'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Map, MapLabelLayer, MapLineLayer, useMap } from '@pgmaps/geo-toolkit/map'
import '@pgmaps/geo-toolkit/styles.css'
import { styles } from '../../src/mapStyles'

const streets: GeoJSON.FeatureCollection<GeoJSON.LineString> = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [-0.01, 0],
          [0.01, 0],
        ],
      },
      properties: { name: 'Orchard Lane' },
    },
  ],
}
const online = { light: '/unavailable-style.json' }

function Readout() {
  const { map, isLoaded } = useMap()
  const [text, setText] = useState('')
  useEffect(() => {
    if (!map || !isLoaded) return
    const sample = () => {
      const layers = map.getStyle().layers
      const labels = layers.find((layer) => layer.type === 'symbol')
      const line = layers.find((layer) => layer.type === 'line')
      if (!labels || !line || labels.source !== line.source) return setText('Missing shared source')
      const names = map.queryRenderedFeatures({ layers: [labels.id] }).map((f) => f.properties.name)
      setText(`${layers.indexOf(labels) > layers.indexOf(line) ? 'above' : 'below'} · ${names[0] ?? 'none'}`)
    }
    map.on('idle', sample)
    return () => {
      map.off('idle', sample)
    }
  }, [map, isLoaded])
  return <output data-testid="labels">{isLoaded ? text : 'Loading'}</output>
}

function Fixture() {
  const [remote, setRemote] = useState(false)
  const [fallback, setFallback] = useState(false)
  const [visible, setVisible] = useState(true)
  const [above, setAbove] = useState(true)
  return (
    <>
      <button onClick={() => setRemote(true)}>Request style</button>
      <button onClick={() => setVisible(!visible)}>Toggle text</button>
      <button onClick={() => setAbove(!above)}>Reverse order</button>
      {fallback && <span>Local fallback</span>}
      <div style={{ width: 720, height: 420 }}>
        <Map
          styles={remote ? online : styles}
          fallbackStyles={remote ? styles : undefined}
          styleTimeoutMs={500}
          onStyleFallback={() => setFallback(true)}
          theme="light"
          center={[0, 0]}
          zoom={14}
          controls={null}
          attributionControl={false}
        >
          <MapLineLayer data={streets} sourceKey="roads" color="#fff" interactive={false} layerOrder={5} />
          <MapLabelLayer
            data={streets}
            sourceKey="roads"
            textField={['get', 'name']}
            placement="line"
            layerOrder={above ? 6 : 4}
            visible={visible}
            font={['sans-serif']}
          />
          <Readout />
        </Map>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
)
