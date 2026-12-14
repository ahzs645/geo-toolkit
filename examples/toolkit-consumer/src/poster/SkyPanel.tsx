import { useEffect, useMemo, useRef } from 'react'
import { Moon, RotateCcw, Sun } from 'lucide-react'
import {
  moonPhase,
  moonTimes,
  skyLightAt,
  solarEvents,
  sunPosition,
  zonedClock,
  zonedTime,
} from '@pgmaps/geo-toolkit/calculations'
import { paintMoonPhase, POSTER_WEATHER, seasonalWeather, type PosterWeather } from '@pgmaps/geo-toolkit/poster'

export interface SkySettings {
  /** Tint the map for the sun at the preview time. */
  light: boolean
  lightStrength: number
  /** YYYY-MM-DD and HH:MM in the place's time zone. */
  day: string
  time: string
  weather: 'off' | 'auto' | PosterWeather
  weatherStrength: number
}

export function defaultSky(timeZone: string): SkySettings {
  return { light: false, lightStrength: 0.8, ...zonedClock(new Date(), timeZone), weather: 'off', weatherStrength: 0.6 }
}

export interface ResolvedSky {
  instant: Date | null
  error: string | null
  sun: { altitude: number; azimuth: number } | null
  weather: PosterWeather
  weatherReason: string | null
}

/** The preview time as an instant, the sun then, and the weather to draw. */
export function resolveSky(sky: SkySettings, center: [number, number], timeZone: string): ResolvedSky {
  let instant: Date | null = null
  let error: string | null = null
  try {
    instant = zonedTime(sky.day, sky.time, timeZone)
  } catch (problem) {
    error = problem instanceof Error ? problem.message : 'Choose a preview time'
  }
  const sun = instant ? sunPosition(instant, center[1], center[0]) : null
  let weather: PosterWeather = 'clear'
  let weatherReason: string | null = null
  if (sky.weather === 'auto') {
    const month = Number(sky.day.slice(5, 7))
    if (month >= 1 && month <= 12) {
      const seasonal = seasonalWeather(center[1], month)
      weather = seasonal.weather
      weatherReason = seasonal.reason
    }
  } else if (sky.weather !== 'off') weather = sky.weather
  return { instant, error, sun, weather, weatherReason }
}

function MoonIcon({ illumination, waxing }: { illumination: number; waxing: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, 64, 64)
    paintMoonPhase(context, 32, 32, 28, illumination, waxing, { lit: '#f3ecd6', dark: '#2c3138' })
  }, [illumination, waxing])
  return <canvas ref={canvas} width={64} height={64} style={{ width: 32, height: 32 }} aria-hidden />
}

const LIGHT_LABELS = {
  day: 'Daylight',
  'golden-hour': 'Golden hour',
  'blue-hour': 'Blue hour',
  twilight: 'Twilight',
  night: 'Night',
} as const

export function SkyPanel({
  sky,
  onSky,
  center,
  timeZone,
  approximateZone,
  resolved,
}: {
  sky: SkySettings
  onSky: (patch: Partial<SkySettings>) => void
  center: [number, number]
  timeZone: string
  approximateZone?: boolean
  resolved: ResolvedSky
}) {
  const [lng, lat] = center
  const clock = (date: Date | null) =>
    date ? new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(date) : '—'
  const day = useMemo(() => {
    try {
      const noon = zonedTime(sky.day, '12:00', timeZone)
      const midnight = zonedTime(sky.day, '00:00', timeZone)
      return { events: solarEvents(noon, lat, lng), moon: moonPhase(noon), moonTimes: moonTimes(midnight, lat, lng) }
    } catch {
      return null
    }
  }, [sky.day, timeZone, lat, lng])

  const jump = (date: Date | null) => date && onSky({ time: zonedClock(date, timeZone).time, light: true })
  const events = day?.events
  const hours = (ms: number) =>
    `${Math.floor(ms / 3_600_000)} h ${String(Math.round((ms % 3_600_000) / 60_000)).padStart(2, '0')} min`

  return (
    <div className="journey-panel">
      <div className="sky-row">
        <label className="studio-field">
          <span>Date</span>
          <input
            type="date"
            value={sky.day}
            onChange={(event) => onSky({ day: event.target.value })}
            aria-label="Preview date"
          />
        </label>
        <label className="studio-field">
          <span>Time</span>
          <input
            type="time"
            value={sky.time}
            onChange={(event) => onSky({ time: event.target.value })}
            aria-label="Preview time"
          />
        </label>
      </div>
      <p className="studio-note">
        Times in {timeZone.replace(/_/g, ' ')}
        {approximateZone ? ' (estimated from longitude)' : ''}.{' '}
        <button type="button" className="studio-link" onClick={() => onSky(zonedClock(new Date(), timeZone))}>
          Use current local time
        </button>
      </p>
      {resolved.error && (
        <p className="studio-note" role="alert">
          {resolved.error}
        </p>
      )}
      {events && (
        <>
          <h3 className="studio-subhead">
            <Sun size={13} aria-hidden /> Sun
          </h3>
          {events.polar ? (
            <p className="studio-note" data-testid="polar">
              {events.polar === 'day'
                ? 'Polar day: the sun stays up all day.'
                : 'Polar night: the sun stays below the horizon.'}
            </p>
          ) : null}
          <dl className="sky-table" aria-label="Sun and moon times">
            <dt>Sunrise</dt>
            <dd>{clock(events.sunrise)}</dd>
            <dt>Solar noon</dt>
            <dd>{clock(events.solarNoon)}</dd>
            <dt>Sunset</dt>
            <dd>{clock(events.sunset)}</dd>
            <dt>Golden hour</dt>
            <dd>
              {clock(events.blueHourMorningEnd)}–{clock(events.goldenHourMorningEnd)} ·{' '}
              {clock(events.goldenHourEveningStart)}–{clock(events.blueHourEveningStart)}
            </dd>
            <dt>Blue hour</dt>
            <dd>
              {clock(events.civilDawn)}–{clock(events.blueHourMorningEnd)} · {clock(events.blueHourEveningStart)}–
              {clock(events.civilDusk)}
            </dd>
            <dt>Daylight</dt>
            <dd>{hours(events.daylightMs)}</dd>
          </dl>
          <div className="studio-choice" role="group" aria-label="Jump to">
            <button
              type="button"
              disabled={!events.goldenHourEveningStart}
              onClick={() =>
                jump(
                  events.goldenHourEveningStart &&
                    events.sunset &&
                    new Date((events.goldenHourEveningStart.getTime() + events.sunset.getTime()) / 2),
                )
              }
            >
              Golden hour
            </button>
            <button
              type="button"
              disabled={!events.blueHourEveningStart}
              onClick={() =>
                jump(
                  events.blueHourEveningStart &&
                    events.civilDusk &&
                    new Date((events.blueHourEveningStart.getTime() + events.civilDusk.getTime()) / 2),
                )
              }
            >
              Blue hour
            </button>
            <button type="button" onClick={() => jump(events.solarNoon)}>
              Noon
            </button>
            <button type="button" onClick={() => jump(events.nadir)}>
              Night
            </button>
          </div>
        </>
      )}
      {resolved.sun && (
        <p className="studio-note" data-testid="sun-readout">
          At {sky.time}: {LIGHT_LABELS[skyLightAt(resolved.sun.altitude)]}, sun {resolved.sun.altitude.toFixed(1)}°
          high, {Math.round(resolved.sun.azimuth)}° from north.
        </p>
      )}
      {day && (
        <div className="sky-moon">
          <MoonIcon illumination={day.moon.illumination} waxing={day.moon.waxing} />
          <span>
            <strong>
              <Moon size={12} aria-hidden /> {day.moon.name}
            </strong>{' '}
            · {Math.round(day.moon.illumination * 100)}% lit
            <br />
            <small className="studio-note">
              Moonrise {clock(day.moonTimes.rise)} · moonset {clock(day.moonTimes.set)}
              {day.moonTimes.alwaysUp ? ' · up all day' : day.moonTimes.alwaysDown ? ' · down all day' : ''}
            </small>
          </span>
        </div>
      )}
      <label className="studio-toggle">
        <span>Light on the poster</span>
        <input
          type="checkbox"
          role="switch"
          checked={sky.light}
          onChange={(event) => onSky({ light: event.target.checked })}
        />
      </label>
      {sky.light && (
        <label className="studio-field">
          <span>Light strength {Math.round(sky.lightStrength * 100)}%</span>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(sky.lightStrength * 100)}
            onChange={(event) => onSky({ lightStrength: Number(event.target.value) / 100 })}
            aria-label="Light strength"
          />
        </label>
      )}
      <h3 className="studio-subhead">Weather</h3>
      <div className="studio-choice" role="group" aria-label="Weather">
        {[
          { id: 'off' as const, label: 'Off' },
          { id: 'auto' as const, label: 'Season' },
          ...POSTER_WEATHER.filter((entry) => entry.id !== 'clear'),
        ].map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={sky.weather === entry.id}
            onClick={() => onSky({ weather: entry.id })}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {sky.weather !== 'off' && (
        <label className="studio-field">
          <span>Weather strength {Math.round(sky.weatherStrength * 100)}%</span>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(sky.weatherStrength * 100)}
            onChange={(event) => onSky({ weatherStrength: Number(event.target.value) / 100 })}
            aria-label="Weather strength"
          />
        </label>
      )}
      {sky.weather === 'auto' && (
        <p className="studio-note">
          {resolved.weatherReason}: {resolved.weather}. Approximate latitude and month rules; no forecast, temperature
          or elevation data.
        </p>
      )}
      <p className="studio-note">Sun and moon times assume a clear horizon. Weather is an artistic preview.</p>
      <button
        type="button"
        className="studio-link"
        onClick={() => onSky({ light: false, weather: 'off', lightStrength: 0.8, weatherStrength: 0.6 })}
      >
        <RotateCcw size={11} aria-hidden /> Reset atmosphere
      </button>
    </div>
  )
}
