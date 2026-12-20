import { streamElevationProfile, isStreamSegment, type HydrologyFeature, type StreamSegment } from '../hydrology.js'
import { formatMeasure } from '../format/index.js'
import { KeyValueRows } from './map-panels.js'

function measure(value: number | null, unit: string, maximumFractionDigits = 2) {
  return formatMeasure(value, unit.trim(), { maximumFractionDigits, fallback: 'Unavailable' })
}

export function StreamElevationProfile({ segment }: { segment: StreamSegment }) {
  const data = streamElevationProfile(segment)
  if (!data) return null
  const min = data.samples.reduce((v, p) => Math.min(v, p.elevationM), Infinity)
  const max = data.samples.reduce((v, p) => Math.max(v, p.elevationM), -Infinity)
  const path = data.samples
    .map(
      ({ distanceM, elevationM }) =>
        `${((distanceM / data.lengthM) * 260).toFixed(2)},${max === min ? 21 : (39 - ((elevationM - min) / (max - min)) * 36).toFixed(2)}`,
    )
    .join(' ')
  const start = data.samples[0].elevationM
  const end = data.samples[data.samples.length - 1].elevationM
  return (
    <div className="rounded-md bg-teal-50 px-2 py-1.5 text-[11px] text-teal-900 dark:bg-teal-950 dark:text-teal-100">
      <div className="flex justify-between">
        <span>Elevation along stream</span>
        <span>Flow →</span>
      </div>
      <svg
        role="img"
        aria-label={`Upstream ${start} m to downstream ${end} m`}
        viewBox="0 0 260 42"
        className="my-1 w-full"
      >
        <polygon points={`0,42 ${path} 260,42`} fill="#14b8a6" fillOpacity=".18" />
        <polyline points={path} stroke="#0d9488" strokeWidth="1.8" fill="none" />
      </svg>
      <div className="flex justify-between tabular-nums">
        <span>{measure(start, ' m', 1)}</span>
        <span>{measure(end, ' m', 1)}</span>
      </div>
    </div>
  )
}

export function HydrologyReadings({ feature, gaugeColor }: { feature: HydrologyFeature; gaugeColor?: string }) {
  if (isStreamSegment(feature)) {
    const p = feature.properties
    return (
      <>
        <KeyValueRows
          variant="divided"
          className="tabular-nums"
          rows={[
            { label: 'Segment length', value: measure(p.lengthM, ' m', 1) },
            { label: 'Strahler order', value: p.order ?? 'Unavailable' },
            { label: 'Mean gradient', value: measure(p.gradientPct, '%', 3) },
            { label: 'Upstream catchment', value: measure(p.upstreamKm2, ' km²', 3) },
            p.group ? { label: 'Watershed group', value: p.group } : null,
          ]}
        />

        <StreamElevationProfile segment={feature} />
      </>
    )
  }
  const p = feature.properties
  return (
    <KeyValueRows
      variant="divided"
      className="tabular-nums"
      rows={[
        { label: 'Discharge', value: measure(p.dischargeM3s, ' m³/s', 4) },
        { label: 'Water level', value: measure(p.levelM, ' m', 3) },
        {
          label: 'Return period',
          value: (
            <span className="inline-flex items-center gap-1">
              {gaugeColor && <span className="size-2 rounded-full" style={{ backgroundColor: gaugeColor }} />}
              {p.returnPeriod || 'Unavailable'}
            </span>
          ),
        },
      ]}
    />
  )
}
