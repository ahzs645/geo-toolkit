import { useMemo, useState } from 'react'
import { circleRing } from '@pgmaps/geo-toolkit/calculations/corridor-geometry'
import { crossingTime, riskLevel, valueAt, type WatchSample } from '@pgmaps/geo-toolkit/calculations/watch'
import {
  Map,
  MapEffects,
  MapSpotlight,
  marchingLine,
  pulseAt,
  rangeRing,
  type ScreenPoint,
} from '@pgmaps/geo-toolkit/map'
import { HorizonTimeline, OutlookChart, RiskMatrix } from '@pgmaps/geo-toolkit/ui'
import { WorkspaceProvider } from '@pgmaps/geo-toolkit/workspace'
import { styles } from './mapStyles'

const SITE = [-120.9, 49.7] as const
const LINE: ScreenPoint[] = [
  [-120.96, 49.66],
  [-120.9, 49.7],
  [-120.85, 49.75],
]
const RULE = { direction: 'above', high: 160, medium: 90 } as const
const drawn = [marchingLine(LINE), rangeRing(SITE, 2500)]
const HIGH = [...drawn, pulseAt(SITE, '#ff5a4d')]
const BELOW = [...drawn, pulseAt(SITE, '#f3b04c')]
/** A made-up flood: an hour a sample, rising for a day and draining for two. */
const flow = Array.from({ length: 97 }, (_, i): WatchSample => {
  const time = i - 24
  return [time, 60 + 170 * Math.exp(-(((time - 20) / 14) ** 2))]
})
const crossing = crossingTime(flow, RULE.high, RULE.direction, 0)

/** A fictional river crossing watched against its threshold: one clock drives the map, the chart and the matrix. */
export function WatchExperience() {
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const value = valueAt(flow, time)
  const level = riskLevel(value, RULE)
  const ring = useMemo(() => circleRing(SITE, 5000), [])
  const effects = level === 'high' ? HIGH : BELOW
  const formatTime = (at: number) => (at < 0 ? `${Math.round(-at)} h ago` : `in ${Math.round(at)} h`)
  return (
    <main style={{ height: '100vh', width: '100%', padding: 0 }}>
      <WorkspaceProvider>
        <div
          className="bg-background text-foreground"
          style={{ display: 'grid', gridTemplateRows: '1fr auto', height: '100%' }}
        >
          <Map styles={styles} center={[...SITE]} zoom={11} attributionControl={false}>
            <MapSpotlight ring={ring} />
            <MapEffects effects={effects} paused={!playing} />
          </Map>
          <div
            style={{
              display: 'grid',
              gap: 16,
              padding: 16,
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            }}
          >
            <section>
              <h1 style={{ fontSize: 16 }}>Fictional river crossing</h1>
              <output aria-label="Flow">{`${value.toFixed(0)} m³/s, ${level} risk`}</output>
              <OutlookChart
                label="River flow"
                unit="m³/s"
                series={flow}
                time={time}
                now={0}
                threshold={{ value: RULE.high, label: 'High at 160' }}
                formatTime={formatTime}
                formatValue={(reading) => reading.toFixed(0)}
                onTimeChange={setTime}
              />
            </section>
            <RiskMatrix
              rowHeight={40}
              items={[
                { id: 'river', label: 'River', likelihood: level === 'high' ? 0.95 : 0.5, consequence: 0.8, level },
              ]}
            />
            <HorizonTimeline
              label="Watch time"
              time={time}
              now={0}
              onTimeChange={setTime}
              playing={playing}
              onPlayingChange={setPlaying}
              segments={[
                { from: -24, to: 0, share: 1, label: 'Past day' },
                { from: 0, to: 48, share: 3, label: 'Next 48 h' },
                { from: 48, to: 72, share: 1, label: 'Day 3' },
              ]}
              horizons={[
                { hours: 0, label: 'Now' },
                { hours: 24, label: '24 h' },
              ]}
              marks={crossing === null ? [] : [{ id: 'river', time: crossing, level: 'high', label: 'High flow' }]}
              onMark={(mark) => setTime(mark.time)}
              ticks={[
                { time: 0, label: 'Now' },
                { time: 24, label: '+24 h' },
              ]}
              title={formatTime(time)}
              formatTime={formatTime}
            />
          </div>
        </div>
      </WorkspaceProvider>
    </main>
  )
}
