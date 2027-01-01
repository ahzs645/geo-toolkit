import { useMemo, useState } from 'react'
import type { Feature, FeatureCollection, Polygon } from 'geojson'
import { boundsCenter } from '@pgmaps/geo-toolkit/calculations'
import { formatMeasure, formatNumber, formatPercent } from '@pgmaps/geo-toolkit/format'
import { Map, MapExtrusionLayer, MapFillLayer, type MapViewport } from '@pgmaps/geo-toolkit/map'
import {
  buildingHeightM,
  offsetPoint,
  siteRectangle,
  summarizeBuildings,
  type StudyBuilding,
} from '@pgmaps/geo-toolkit/planning'
import {
  Button,
  MapSidebarShell,
  NumericRangeField,
  SegmentedControl,
  SelectField,
  mapTooltipHtml,
  SidebarSection,
  StatGroup,
} from '@pgmaps/geo-toolkit/ui'
import { MAP_SIDEBAR_CLASS, MapSectionLayout, useIsMobile, WorkspaceProvider } from '@pgmaps/geo-toolkit/workspace'
import { MapReadyState } from './MapReadyState'
import { styles } from './mapStyles'

const centre: [number, number] = [-2.75, 50.95]
const storeyM = 3
const depthM = 20
const lotWidthM = 60
const lotDepthM = 40

// Synthetic lots with a 12 m street grid. Only the middle lot enters the calculation.
const lots: FeatureCollection<Polygon> = { type: 'FeatureCollection', features: [] }
type Footprint = { id: string; name: string; colour: string; heightM: number | null }
const neighbours: Feature<Polygon, Footprint>[] = []
for (let x = -3; x <= 3; x++) {
  for (let y = -4; y <= 4; y++) {
    const origin = offsetPoint(centre, x * (lotWidthM + 12), y * (lotDepthM + 12))
    const id = `lot-${x}-${y}`
    const site = x === 0 && y === 0
    lots.features.push({
      type: 'Feature',
      geometry: siteRectangle(origin, lotWidthM, lotDepthM),
      properties: { id, colour: site ? '#fff2c8' : '#d4e3d1' },
    })
    if (!site)
      neighbours.push({
        type: 'Feature',
        geometry: siteRectangle(origin, 26 + x * 3, 18 + y * 2),
        properties: {
          id,
          name: `Neighbour ${neighbours.length + 1}`,
          colour: '#9fadb4',
          heightM: (2 + (Math.abs(x + y) % 3)) * storeyM,
        },
      })
  }
}

function design(widthM: number, floors: number) {
  const building: StudyBuilding = {
    id: 'proposal',
    name: 'Orchard Lane',
    source: 'Example',
    use: 'Housing',
    floors,
    heightM: null,
    geometry: siteRectangle(centre, widthM, depthM),
    // All four corners stay inside this parcel across the full slider range.
    footprintM2: widthM * depthM,
  }
  const heightM = buildingHeightM(building, storeyM)
  const summary = summarizeBuildings([building], lotWidthM * lotDepthM, storeyM)
  const data: FeatureCollection<StudyBuilding['geometry'], Footprint> = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: building.geometry,
        properties: { id: building.id, name: building.name, colour: '#048575', heightM },
      },
      ...neighbours,
    ],
  }
  return { data, summary, heightM }
}

const views = [
  { value: 'plan', label: '2D' },
  { value: 'model', label: '3D' },
] as const
const colour = ['get', 'colour'] as const
const height = ['get', 'heightM'] as const

export function PlanningExperience() {
  const siteZoom = useIsMobile() ? 17.6 : 18.5
  const [width, setWidth] = useState(24)
  const [floors, setFloors] = useState(4)
  const [camera, setCamera] = useState<MapViewport>({
    center: centre,
    zoom: siteZoom,
    pitch: 0,
    bearing: 0,
  })
  const { data, summary, heightM } = useMemo(() => design(width, floors), [width, floors])
  const [selected, setSelected] = useState('')
  function inspect(id: string) {
    setSelected(id)
    const center = boundsCenter(data.features.find(({ properties }) => properties.id === id)?.geometry)
    if (center) setCamera({ ...camera, center })
  }
  const inspection = {
    selectedId: selected || null,
    onFeatureClick: (id: string) => setSelected(id),
    hoverHtml: ({ name, heightM }: Record<string, unknown>) =>
      mapTooltipHtml({
        title: String(name),
        subtitle: formatMeasure(typeof heightM === 'number' ? heightM : null, 'm'),
      }),
  }
  const model = camera.pitch > 0
  const sidebar = (
    <MapSidebarShell className={MAP_SIDEBAR_CLASS} title="Orchard Lane" subtitle="Willow Bay · Fictional site">
      <SidebarSection
        title="Proposal dimensions"
        subtitle={`Orchard Lane is ${depthM} m deep. Each floor adds ${storeyM} m.`}
      >
        <div style={{ display: 'grid', gap: 18 }}>
          <SegmentedControl
            label="Building view"
            options={views}
            value={model ? 'model' : 'plan'}
            onChange={(view) =>
              setCamera({ ...camera, pitch: view === 'model' ? 50 : 0, bearing: view === 'model' ? -28 : 0 })
            }
          />
          <NumericRangeField label="Width" min={10} max={50} step={2} unit="m" value={width} onChange={setWidth} />
          <NumericRangeField label="Floors" min={1} max={10} value={floors} onChange={setFloors} />
          <SelectField label="Inspect building" value={selected} onChange={(event) => inspect(event.target.value)}>
            <option value="">Choose here or on the map</option>
            {data.features.map(({ properties }) => (
              <option key={properties.id} value={properties.id}>
                {properties.name} · {formatMeasure(properties.heightM, 'm')}
              </option>
            ))}
          </SelectField>
          <Button variant="outline" onClick={() => setCamera({ ...camera, center: centre, zoom: siteZoom })}>
            Centre on site
          </Button>
        </div>
      </SidebarSection>
      <SidebarSection
        title="Site measures"
        subtitle={`Only the highlighted ${lotWidthM} × ${lotDepthM} m lot is counted.`}
        aria-live="polite"
      >
        <StatGroup
          variant="tiles"
          size="sm"
          columns={2}
          items={[
            { label: 'Building height', value: formatMeasure(heightM, 'm') },
            { label: 'Lot coverage', value: formatPercent(summary.coverage) },
            { label: 'Floor area', value: formatMeasure(summary.floorAreaM2, 'm²') },
            {
              label: 'Floor area ratio',
              value: formatNumber(summary.far, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
            },
          ]}
        />
      </SidebarSection>
    </MapSidebarShell>
  )
  return (
    <main style={{ height: '100dvh', width: '100%', padding: 0 }}>
      <WorkspaceProvider theme="light">
        <MapSectionLayout
          sidebar={sidebar}
          desktopSidebarWidth={320}
          mobilePeekTitle="Orchard Lane"
          mobilePeekSubtitle={`${floors} ${floors === 1 ? 'floor' : 'floors'} · ${formatMeasure(heightM, 'm')}`}
        >
          <Map
            styles={styles}
            viewport={camera}
            onViewportChange={setCamera}
            loader="spinner"
            attributionControl={false}
          >
            <MapFillLayer
              data={lots}
              interactive={false}
              fillColor={colour}
              lineColor="#ffffff"
              lineWidth={3}
              fillOpacity={1}
            />
            {model ? (
              <MapExtrusionLayer data={data} color={colour} height={height} hoverColor="#6ba8ab" {...inspection} />
            ) : (
              <MapFillLayer data={data} fillColor={colour} lineColor="#354c55" fillOpacity={1} {...inspection} />
            )}
            <MapReadyState buildingId="proposal" />
          </Map>
        </MapSectionLayout>
      </WorkspaceProvider>
    </main>
  )
}
