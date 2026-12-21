import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { globeAnchorStyle, GlobeMap, type GlobeArc } from '@pgmaps/geo-toolkit/globe'
import { haversineKm } from '@pgmaps/geo-toolkit/calculations'
import {
  Orbit,
  ArrowLeft,
  PlaneTakeoff,
  ChevronDown,
  Globe2,
  Map as FlatMap,
  RotateCcw,
  Sun,
  Moon,
  SlidersHorizontal,
  Rotate3d,
  Move,
  Pause,
  Play,
  Check,
  ArrowRight,
} from 'lucide-react'
import './flights.css'

type Airport = { code: string; city: string; location: [number, number] }
const airports: Airport[] = [
  { code: 'LHR', city: 'London', location: [51.47, -0.45] },
  { code: 'JFK', city: 'New York', location: [40.64, -73.78] },
  { code: 'GRU', city: 'São Paulo', location: [-23.43, -46.47] },
  { code: 'CPT', city: 'Cape Town', location: [-33.97, 18.6] },
  { code: 'DXB', city: 'Dubai', location: [25.25, 55.36] },
  { code: 'DEL', city: 'New Delhi', location: [28.56, 77.1] },
  { code: 'HND', city: 'Tokyo', location: [35.55, 139.78] },
  { code: 'SIN', city: 'Singapore', location: [1.36, 103.99] },
  { code: 'SYD', city: 'Sydney', location: [-33.94, 151.18] },
]
const modes = ['Flow', 'Draw', 'Static'] as const
const controls = [
  ['arcHeight', 'Arc height', 0, 0.65, 0.01],
  ['arcWidth', 'Line width', 0.2, 4, 0.1],
  ['trail', 'Trail length', 0.02, 0.8, 0.01],
  ['speed', 'Speed', 0.25, 3, 0.25],
  ['size', 'Marker size', 0.005, 0.04, 0.001],
  ['markerElevation', 'Elevation', 0, 0.12, 0.005],
  ['markerSurface', 'Surface blend', 0, 1, 0.05],
  ['mapSamples', 'Land dots', 4000, 25000, 1000],
  ['mapBrightness', 'Brightness', 1, 12, 0.5],
  ['scale', 'Zoom', 0.6, 1.6, 0.05],
] as const
const defaults = {
  arcHeight: 0.24,
  arcWidth: 0.72,
  speed: 1,
  trail: 0.17,
  size: 0.023,
  markerElevation: 0.015,
  markerSurface: 0,
  mapSamples: 24000,
  mapBrightness: 6,
  scale: 1.04,
}
function rgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16)
  return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]
}
function km(distance: number) {
  return Math.round(distance).toLocaleString('en-US') + ' km'
}

export default function FlightProject() {
  const [reset, setReset] = useState(0)
  useEffect(() => {
    document.title = 'Flight paths · Geo Toolkit'
  }, [])
  return <Flights key={reset} reset={() => setReset(reset + 1)} />
}

function Flights({ reset }: { reset: () => void }) {
  const [hub, setHub] = useState(airports[0])
  const [selected, select] = useState('')
  const [flat, setFlat] = useState(0)
  const [dark, setDark] = useState(true)
  const [spin, setSpin] = useState(false)
  const [playing, play] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [settings, configure] = useState(false)
  const [mode, setMode] = useState<(typeof modes)[number]>('Flow')
  const [labels, setLabels] = useState('Codes')
  const [color, setColor] = useState('#ffb85c')
  const [dots, setDots] = useState('#88ddff')
  const [style, setStyle] = useState(defaults)
  const { size, speed, trail, ...appearance } = style
  const destinations = airports
    .filter((a) => a !== hub)
    .map((a) => ({ ...a, distance: haversineKm(...hub.location, ...a.location) }))
    .sort((a, b) => a.distance - b.distance)
  const routes = destinations.filter((a) => !selected || a.code === selected)
  const active = [hub, ...routes]
  const target = routes[0]
  const delta = ((target.location[1] - hub.location[1] + 540) % 360) - 180
  const longitude = hub.location[1] + (selected ? delta / 2 : 0)
  const latitude = selected ? (target.location[0] + hub.location[0]) / 2 : hub.location[0]
  const hue = rgb(color)
  const accent = dark ? hue : (hue.map((c) => c * 0.72) as typeof hue)
  const arcs: GlobeArc[] = routes.map((a) => ({ from: hub.location, to: a.location, id: a.code }))
  const clock = useRef({ last: 0, phase: 0 })
  function animate(seconds: number) {
    const time = clock.current
    if (playing) time.phase += (seconds - time.last) * speed
    time.last = seconds
    const animated = arcs.map((arc, i): GlobeArc => {
      const t = (time.phase / (3 + routes[i].distance / 4000) + i * 0.137) % 1
      return {
        ...arc,
        id: mode === 'Draw' ? arc.id : undefined,
        color: accent,
        progress:
          mode === 'Draw' ? Math.min(1, t * 1.4) : [Math.max(0, t * (1 + trail) - trail), Math.min(1, t * (1 + trail))],
      }
    })
    return { arcs: mode === 'Draw' ? animated : [...arcs, ...animated] }
  }
  const transition = useRef(0)
  useEffect(() => () => cancelAnimationFrame(transition.current), [])
  function unfold(to: number) {
    cancelAnimationFrame(transition.current)
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setFlat(to)
      return
    }
    const start = performance.now()
    function tick(now: number) {
      const t = Math.min(1, (now - start) / 1000)
      setFlat(flat + (to - flat) * t * t * (3 - 2 * t))
      if (t < 1) transition.current = requestAnimationFrame(tick)
    }
    transition.current = requestAnimationFrame(tick)
  }
  return (
    <main className={'flights ' + (dark ? 'night' : 'day')} style={{ '--route': color } as CSSProperties}>
      <header>
        <a href="/">
          <Orbit size={26} />
          Geo Toolkit
        </a>
        <span>/</span>Projects
        <button className="theme" aria-label={dark ? 'Light theme' : 'Dark theme'} onClick={() => setDark(!dark)}>
          {dark ? <Sun /> : <Moon />}
        </button>
        <button onClick={reset}>
          <RotateCcw />
          Reset
        </button>
      </header>
      <div className="flight-body">
        <aside>
          <div className="flight-heading">
            <div>
              <small>Interactive atlas</small>
              <h1>Flight paths</h1>
            </div>
            <button
              title="Customize lines, markers and globe"
              aria-label="Customize appearance"
              aria-pressed={settings}
              onClick={() => configure(!settings)}
            >
              <SlidersHorizontal />
            </button>
          </div>
          {settings ? (
            <div className="flight-options">
              <button onClick={() => configure(false)}>
                <ArrowLeft />
                Back to routes
              </button>
              <div className="flight-tabs">
                {modes.map((m) => (
                  <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>
                    {m}
                  </button>
                ))}
              </div>
              <label>
                Labels
                <select value={labels} onChange={(e) => setLabels(e.target.value)}>
                  {['Codes', 'Cities', 'Distances', 'Pulse', 'Bars', 'None'].map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </label>
              <label>
                Routes
                <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
              </label>
              <label>
                Land
                <input type="color" value={dots} onChange={(e) => setDots(e.target.value)} />
              </label>
              {controls
                .filter(([key]) => (key !== 'trail' || mode === 'Flow') && (key !== 'speed' || mode !== 'Static'))
                .map(([key, name, min, max, step]) => (
                  <label key={key}>
                    {name}
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={style[key]}
                      onChange={(e) => setStyle({ ...style, [key]: +e.target.value })}
                    />
                    <output>{style[key]}</output>
                  </label>
                ))}
            </div>
          ) : (
            <>
              <label className="origin">
                <small>Departure airport</small>
                <span>
                  <PlaneTakeoff />
                  {hub.city}
                  <b>{hub.code}</b>
                  <ChevronDown />
                </span>
                <select
                  aria-label="Departure airport"
                  value={hub.code}
                  onChange={(e) => {
                    setHub(airports.find((a) => a.code === e.target.value)!)
                    select('')
                  }}
                >
                  {airports.map((a) => (
                    <option value={a.code} key={a.code}>
                      {a.city} · {a.code}
                    </option>
                  ))}
                </select>
              </label>
              <div className="route-head">
                <small>Destinations</small>
                <button aria-pressed={!selected} onClick={() => select('')}>
                  All routes
                </button>
              </div>
              <div className="flight-list">
                {destinations.map((a) => (
                  <button
                    key={a.code}
                    aria-pressed={selected === a.code}
                    onClick={() => select(selected === a.code ? '' : a.code)}
                  >
                    <b>{a.code}</b>
                    {a.city}
                    <span>{km(a.distance)}</span>
                    {selected === a.code ? <Check /> : <ArrowRight />}
                  </button>
                ))}
              </div>
              <p>Illustrative routes · Great-circle distances</p>
            </>
          )}
        </aside>
        <section aria-label="Route viewer">
          <div className="flight-tools">
            <span>
              <Move /> Drag to rotate
            </span>
            <button aria-pressed={spin && flat < 1} disabled={flat === 1} onClick={() => setSpin(!spin)}>
              <Rotate3d />
              Auto-rotate
            </button>
          </div>
          <GlobeMap
            label={hub.city + ' to ' + routes.map((a) => a.city).join(', ')}
            style={{ width: '100%', height: '100%', aspectRatio: 'auto' }}
            theme={dark ? 'dark' : 'light'}
            phi={Math.PI * (-0.5 - longitude / 180)}
            theta={latitude * 0.007}
            flatten={flat}
            autoRotate={spin ? 0.1 : false}
            {...appearance}
            baseColor={rgb(dots)}
            glowColor={dark ? [0.12, 0.38, 0.69] : [0.55, 0.8, 1]}
            mapBaseBrightness={dark ? 0.085 : 0.18}
            markerColor={accent}
            markers={active.map((a) => ({
              id: a.code,
              location: a.location,
              size: a === hub ? size * 1.5 : size,
              color: a === hub ? (dark ? [1, 1, 1] : [0, 0.2, 0.5]) : accent,
            }))}
            arcs={arcs}
            arcColor={mode === 'Static' ? accent : dark ? [0.54, 0.42, 0.29] : [0.68, 0.59, 0.51]}
            paused={!playing}
            onFrame={mode !== 'Static' ? animate : undefined}
            fallback={<p>WebGL is unavailable. You can still explore routes and distances in the airport list.</p>}
          >
            {labels === 'Distances'
              ? routes.map((a) => (
                  <span className="airport" key={a.code} style={globeAnchorStyle(a.code, 'arc')}>
                    {km(a.distance)}
                  </span>
                ))
              : labels !== 'None' &&
                active.map((a) => (
                  <span
                    key={a.code}
                    style={globeAnchorStyle(a.code)}
                    className={
                      'airport ' +
                      (a === hub ? 'hub ' : '') +
                      (labels === 'Bars' && a !== hub ? 'bar' : labels === 'Pulse' ? 'pulse' : '')
                    }
                  >
                    {labels === 'Bars' && a !== hub ? (
                      <i style={{ height: Math.round(haversineKm(...hub.location, ...a.location) / 250) }} />
                    ) : labels === 'Pulse' ? (
                      ''
                    ) : labels === 'Cities' ? (
                      a.city
                    ) : (
                      a.code
                    )}
                  </span>
                ))}
          </GlobeMap>
          <div className="flight-bottom">
            <div className="flight-legend">
              <i />
              {hub.code} origin
              <i /> {routes.length} {routes.length === 1 ? 'destination' : 'destinations'}
            </div>
            <div className="flight-slider">
              <button
                disabled={mode === 'Static'}
                aria-label={mode === 'Static' ? 'Static routes' : playing ? 'Pause routes' : 'Play routes'}
                onClick={() => play(!playing)}
              >
                {playing && mode !== 'Static' ? <Pause /> : <Play />}
              </button>
              <button onClick={() => unfold(0)} aria-pressed={flat === 0}>
                <Globe2 />
                Globe
              </button>
              <input
                aria-label="Flatten globe"
                type="range"
                min="0"
                max="1"
                step="0.001"
                value={flat}
                onChange={(e) => {
                  cancelAnimationFrame(transition.current)
                  setFlat(+e.target.value)
                }}
              />
              <button onClick={() => unfold(1)} aria-pressed={flat === 1}>
                <FlatMap />
                Map
              </button>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}
