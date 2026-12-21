import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import {
  ArrowUpDown,
  Crosshair,
  Eye,
  EyeOff,
  FileUp,
  Film,
  LocateFixed,
  MapPin,
  Pause,
  Play,
  Route,
  Square,
  Trash2,
  Circle,
  Download,
} from 'lucide-react'
import {
  parseTrackFile,
  simplifyTrack,
  trackIsTimed,
  trackProgress,
  trackStats,
  trackToGpx,
  type TrackPoint,
} from '@pgmaps/geo-toolkit/calculations'
import { downloadBlob } from '@pgmaps/geo-toolkit/export'
import { POSTER_MARKER_STYLES, POSTER_ROUTE_STYLES, type PosterRouteStyle } from '@pgmaps/geo-toolkit/poster'
import {
  deleteJourney,
  formatDistance,
  formatDuration,
  formatSpeed,
  MAX_VISIBLE_JOURNEYS,
  newJourneyId,
  planRoute,
  ROUTE_COLOURS,
  saveJourney,
  searchPlaces,
  TRAVEL_MODES,
  type Journey,
  type Place,
  type TravelMode,
} from './journeys'
import type { PinSettings } from './marks'

export type ClipFormat = 'webm' | 'mp4'
export type ClipShape = 'poster' | 'square' | 'story'

export interface ClipRequest {
  journeyId: string
  seconds: number
  format: ClipFormat
  shape: ClipShape
}

interface JourneyPanelProps {
  map: MapLibreMap | null
  /** Map container px per poster px: the preview's street-detail scale. */
  detail: number
  center: [number, number]
  pinColour: string
  pin: PinSettings | null
  onPin: Dispatch<SetStateAction<PinSettings | null>>
  journeys: Journey[]
  onJourneys: Dispatch<SetStateAction<Journey[]>>
  routeStyle: PosterRouteStyle
  onRouteStyle: (style: PosterRouteStyle) => void
  routeWidth: number
  onRouteWidth: (width: number) => void
  replay: { journeyId: string; fraction: number } | null
  onReplay: Dispatch<SetStateAction<{ journeyId: string; fraction: number } | null>>
  onClip: (request: ClipRequest) => void
  busy: boolean
}

/** Wait for one click on the map and return where it landed. */
function pickOnMap(map: MapLibreMap): Promise<[number, number]> {
  return new Promise((resolve) => {
    const canvas = map.getCanvas()
    const cursor = canvas.style.cursor
    canvas.style.cursor = 'crosshair'
    map.once('click', (event) => {
      canvas.style.cursor = cursor
      resolve([event.lngLat.lng, event.lngLat.lat])
    })
  })
}

function currentPosition(): Promise<[number, number]> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location is unavailable in this browser.'))
    navigator.geolocation.getCurrentPosition(
      (position) => resolve([position.coords.longitude, position.coords.latitude]),
      (error) =>
        reject(
          new Error(
            error.code === error.PERMISSION_DENIED
              ? 'Location access was denied. Allow location in your browser to try again.'
              : 'Your location could not be found. Try again.',
          ),
        ),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 },
    )
  })
}

function PlaceSearch({
  label,
  value,
  near,
  onPlace,
  map,
  allowLocation,
}: {
  label: string
  value: Place | null
  near: [number, number]
  onPlace: (place: Place | null) => void
  map: MapLibreMap | null
  allowLocation?: boolean
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Place[]>([])
  // Under three letters, or showing the chosen place's own name, there's nothing to suggest.
  const searching = query.trim().length >= 3 && query !== value?.label
  const shown = searching ? results : []
  const [status, setStatus] = useState<string | null>(null)
  useEffect(() => {
    if (!searching) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searchPlaces(query, { near, signal: controller.signal })
        .then((found) => {
          setResults(found)
          setStatus(found.length ? null : 'No addresses found. Try a street and city, or choose on map.')
        })
        .catch((error: unknown) => {
          if (!(error instanceof DOMException && error.name === 'AbortError'))
            setStatus(error instanceof Error ? error.message : 'Search failed.')
        })
    }, 350)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query]) // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (place: Place) => {
    onPlace(place)
    setQuery(place.label)
    setResults([])
    setStatus(null)
  }
  return (
    <div className="place-search">
      <label className="studio-field">
        <span>{label}</span>
        <input
          value={query}
          placeholder="Search address or choose on map"
          onChange={(event) => {
            setQuery(event.target.value)
            if (value) onPlace(null)
          }}
          aria-label={label}
        />
      </label>
      {shown.length > 0 && (
        <ul className="place-results" role="listbox" aria-label={`${label} suggestions`}>
          {shown.map((place, index) => (
            <li key={`${place.label}-${index}`}>
              <button type="button" role="option" aria-selected={false} onClick={() => choose(place)}>
                {place.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="place-actions">
        <button
          type="button"
          disabled={!map}
          onClick={async () => {
            if (!map) return
            setStatus(`Tap the ${label.toLowerCase()} on the map`)
            const center = await pickOnMap(map)
            choose({
              name: 'Point on map',
              label: `Point on map (${center[1].toFixed(4)}, ${center[0].toFixed(4)})`,
              center,
              kind: 'point',
            })
          }}
        >
          <Crosshair size={13} aria-hidden /> Choose on map
        </button>
        {allowLocation && (
          <button
            type="button"
            onClick={async () => {
              try {
                setStatus('Finding your location…')
                const center = await currentPosition()
                choose({ name: 'My location', label: 'My location', center, kind: 'gps' })
              } catch (error) {
                setStatus(error instanceof Error ? error.message : 'Your location could not be found.')
              }
            }}
          >
            <LocateFixed size={13} aria-hidden /> My location
          </button>
        )}
      </div>
      {status && <p className="studio-note">{status}</p>}
    </div>
  )
}

const REPLAY_SECONDS = 16

export function JourneyPanel(props: JourneyPanelProps) {
  const { map, journeys, onJourneys, replay, onReplay, pin, onPin } = props
  const [message, setMessage] = useState<string | null>(null)
  const [tab, setTab] = useState<'import' | 'plan' | 'record'>('import')
  const [from, setFrom] = useState<Place | null>(null)
  const [to, setTo] = useState<Place | null>(null)
  const [mode, setMode] = useState<TravelMode>('foot')
  const [planning, setPlanning] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [clip, setClip] = useState<Omit<ClipRequest, 'journeyId'>>({ seconds: 8, format: 'webm', shape: 'poster' })
  const fileInput = useRef<HTMLInputElement>(null)

  // GPS recording.
  const [recording, setRecording] = useState<'idle' | 'recording' | 'paused'>('idle')
  const [recorded, setRecorded] = useState<TrackPoint[]>([])
  const watch = useRef<number | null>(null)
  const stopWatch = () => {
    if (watch.current != null) navigator.geolocation.clearWatch(watch.current)
    watch.current = null
  }
  const startWatch = () => {
    if (!navigator.geolocation) {
      setMessage('GPS is unavailable in this browser.')
      return
    }
    setRecording('recording')
    setMessage('Recording GPS. Keep this page open while recording.')
    watch.current = navigator.geolocation.watchPosition(
      (position) => {
        if (position.coords.accuracy > 60) {
          setMessage('Waiting for an accurate, fresh GPS position…')
          return
        }
        const point: TrackPoint = {
          lng: position.coords.longitude,
          lat: position.coords.latitude,
          time: position.timestamp,
        }
        if (position.coords.altitude != null) point.ele = position.coords.altitude
        setRecorded((points) => [...points, point])
        setMessage('Recording GPS.')
      },
      (error) => {
        stopWatch()
        setRecording('paused')
        setMessage(
          error.code === error.PERMISSION_DENIED
            ? 'GPS permission denied. Allow location access, then resume recording.'
            : error.code === error.TIMEOUT
              ? 'GPS timed out. Move to a clear outdoor area and resume recording.'
              : 'GPS position unavailable. Resume recording when a signal is available.',
        )
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
    )
  }
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === 'hidden' && watch.current != null) {
        stopWatch()
        setRecording('paused')
        setMessage('Recording stopped while this page was hidden. Resume to continue.')
      }
    }
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      stopWatch()
    }
  }, [])

  const visibleCount = journeys.filter((journey) => journey.visible).length
  const nextColour = ROUTE_COLOURS[journeys.length % ROUTE_COLOURS.length]

  const fitTo = (journey: Journey) => {
    const bounds = trackStats(journey.track).bounds
    if (!map || !bounds) return
    const padding = map.getContainer().clientWidth * 0.1
    map.fitBounds(
      [
        [bounds[0], bounds[1]],
        [bounds[2], bounds[3]],
      ],
      { padding, duration: 0, maxZoom: 16 + props.detail },
    )
  }

  const addJourney = async (journey: Journey) => {
    const withVisibility = { ...journey, visible: visibleCount < MAX_VISIBLE_JOURNEYS }
    onJourneys((current) => [withVisibility, ...current])
    fitTo(withVisibility)
    try {
      await saveJourney(withVisibility)
    } catch {
      setMessage('Saved for this visit only: device storage is unavailable.')
    }
  }

  const update = (id: string, patch: Partial<Journey>) =>
    onJourneys((current) =>
      current.map((journey) => {
        if (journey.id !== id) return journey
        const next = { ...journey, ...patch }
        void saveJourney(next).catch(() => undefined)
        return next
      }),
    )

  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return
    setMessage(null)
    for (const file of Array.from(files)) {
      if (file.size > 16 * 1024 * 1024) {
        setMessage(`${file.name} is over 16 MB.`)
        continue
      }
      try {
        const tracks = parseTrackFile(file.name, new Uint8Array(await file.arrayBuffer()))
        if (!tracks.length) throw new Error('Activity saved without GPS points. No movement was recorded.')
        for (const [index, track] of tracks.entries()) {
          const name = track.name ?? file.name.replace(/\.[^.]+$/, '') + (tracks.length > 1 ? ` ${index + 1}` : '')
          await addJourney({
            id: newJourneyId(),
            name,
            kind: 'imported',
            ...(track.type ? { type: track.type } : {}),
            // Keep the timeline; drop points closer than a metre to the line.
            track: track.points.length > 20_000 ? simplifyTrack(track, 1) : track,
            color: ROUTE_COLOURS[(journeys.length + index) % ROUTE_COLOURS.length],
            visible: true,
            createdAt: Date.now(),
          })
        }
        setMessage(`Imported ${file.name} on this device. Nothing has been uploaded.`)
      } catch (error) {
        setMessage(`${file.name}: ${error instanceof Error ? error.message : 'could not be read'}`)
      }
    }
  }

  const findRoute = async () => {
    if (!from || !to) {
      setMessage('Choose a starting point and a destination.')
      return
    }
    setPlanning(true)
    setMessage('Finding route…')
    try {
      const route = await planRoute(from.center, to.center, mode)
      await addJourney({
        id: newJourneyId(),
        name: `${from.name} → ${to.name}`,
        kind: 'planned',
        type: mode === 'foot' ? 'walking' : mode === 'bike' ? 'cycling' : 'driving',
        track: { points: route.coordinates.map(([lng, lat]) => ({ lng, lat })) },
        color: nextColour,
        visible: true,
        createdAt: Date.now(),
        estimate: { distanceM: route.distanceM, durationS: route.durationS, mode },
      })
      setMessage(
        `Planned route saved on this device: ${formatDistance(route.distanceM)}, about ${formatDuration(route.durationS * 1000)}.`,
      )
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Route planning failed.')
    } finally {
      setPlanning(false)
    }
  }

  const finishRecording = async () => {
    stopWatch()
    setRecording('idle')
    if (recorded.length < 2) {
      setMessage('Recording discarded: no movement was recorded.')
      setRecorded([])
      return
    }
    const when = new Date(recorded[0].time ?? Date.now())
    await addJourney({
      id: newJourneyId(),
      name: `Recording · ${when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`,
      kind: 'recorded',
      track: { points: recorded },
      color: nextColour,
      visible: true,
      createdAt: Date.now(),
    })
    setRecorded([])
    setMessage('Activity saved on this device.')
  }

  // Replay transport.
  const replaying = replay ? journeys.find((journey) => journey.id === replay.journeyId) : undefined
  useEffect(() => {
    if (!playing || !replay) return
    let frame = 0
    let last = performance.now()
    const tick = (now: number) => {
      const step = ((now - last) / 1000 / REPLAY_SECONDS) * speed
      last = now
      onReplay((current) => (current ? { ...current, fraction: Math.min(1, current.fraction + step) } : current))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, speed, onReplay, replay?.journeyId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (playing && replay && replay.fraction >= 1) setPlaying(false)
  }, [playing, replay])

  const replayInfo = (() => {
    if (!replaying || !replay) return null
    const timed = trackIsTimed(replaying.track)
    const progress = trackProgress(replaying.track, replay.fraction)
    const start = replaying.track.points[0].time
    return {
      timed,
      distance: formatDistance(progress.distanceM),
      elapsed: timed && progress.time != null && start != null ? formatDuration(progress.time - start) : null,
    }
  })()

  return (
    <div className="journey-panel">
      <h3 className="studio-subhead">
        <MapPin size={13} aria-hidden /> Pin
      </h3>
      {pin ? (
        <>
          <div className="studio-choice" role="group" aria-label="Pin style">
            {POSTER_MARKER_STYLES.map((style) => (
              <button
                key={style.id}
                type="button"
                aria-pressed={pin.style === style.id}
                onClick={() => onPin({ ...pin, style: style.id })}
              >
                {style.label}
              </button>
            ))}
          </div>
          <label className="studio-field">
            <span>Pin label</span>
            <input
              value={pin.label}
              maxLength={40}
              placeholder="Our home · We met · I am here"
              onChange={(event) => onPin({ ...pin, label: event.target.value })}
            />
          </label>
          <div className="colour-row" role="group" aria-label="Pin colour">
            {[props.pinColour, ...ROUTE_COLOURS].map((colour, index) => (
              <button
                key={`${colour}-${index}`}
                type="button"
                aria-label={index ? colour : 'Theme colour'}
                aria-pressed={pin.color === colour}
                style={{ background: colour }}
                onClick={() => onPin({ ...pin, color: colour })}
              />
            ))}
          </div>
          <div className="place-actions">
            <button
              type="button"
              disabled={!map}
              onClick={() => map && onPin({ ...pin, lngLat: map.getCenter().toArray() as [number, number] })}
            >
              <Crosshair size={13} aria-hidden /> Move to map centre
            </button>
            <button type="button" onClick={() => onPin(null)}>
              <Trash2 size={13} aria-hidden /> Remove pin
            </button>
          </div>
        </>
      ) : (
        <div className="place-actions">
          <button
            type="button"
            disabled={!map}
            onClick={() =>
              map &&
              onPin({
                lngLat: map.getCenter().toArray() as [number, number],
                style: 'heart',
                label: '',
                color: props.pinColour,
              })
            }
          >
            <MapPin size={13} aria-hidden /> Pin center
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                setMessage('Finding your location…')
                const lngLat = await currentPosition()
                onPin({ lngLat, style: 'pin', label: 'I am here', color: props.pinColour })
                map?.setCenter(lngLat)
                setMessage(null)
              } catch (error) {
                setMessage(`${error instanceof Error ? error.message : 'Location unavailable'} Use Pin center instead.`)
              }
            }}
          >
            <LocateFixed size={13} aria-hidden /> I am here
          </button>
        </div>
      )}

      <h3 className="studio-subhead">
        <Route size={13} aria-hidden /> Journeys
      </h3>
      <div className="studio-choice" role="tablist" aria-label="Add route method">
        {(
          [
            ['import', 'Import'],
            ['plan', 'Plan'],
            ['record', 'Record'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'import' && (
        <div className="journey-tab">
          <input
            ref={fileInput}
            type="file"
            accept=".gpx,.tcx,.fit,application/gpx+xml"
            multiple
            hidden
            aria-label="Import activity file"
            onChange={(event) => {
              void importFiles(event.target.files)
              event.target.value = ''
            }}
          />
          <button type="button" className="studio-wide-button" onClick={() => fileInput.current?.click()}>
            <FileUp size={14} aria-hidden /> Import activity file
          </button>
          <p className="studio-note">GPX · FIT · TCX up to 16 MB. Read on this device; nothing is uploaded.</p>
          <details className="studio-help">
            <summary>How to bring a track from your watch</summary>
            <p>
              Garmin Connect: open the activity, the gear menu, then <em>Export to GPX</em> or <em>Export Original</em>{' '}
              (FIT). Strava: the activity’s ⋯ menu, <em>Export GPX</em>. Most other apps share a GPX file from the
              activity’s share menu.
            </p>
          </details>
        </div>
      )}
      {tab === 'plan' && (
        <div className="journey-tab">
          <PlaceSearch
            label="Starting point"
            value={from}
            near={props.center}
            onPlace={setFrom}
            map={map}
            allowLocation
          />
          <button
            type="button"
            className="swap-button"
            aria-label="Swap start and destination"
            onClick={() => {
              setFrom(to)
              setTo(from)
            }}
          >
            <ArrowUpDown size={13} aria-hidden />
          </button>
          <PlaceSearch label="Destination" value={to} near={props.center} onPlace={setTo} map={map} />
          <div className="studio-choice" role="group" aria-label="Travel by">
            {TRAVEL_MODES.map((entry) => (
              <button key={entry.id} type="button" aria-pressed={mode === entry.id} onClick={() => setMode(entry.id)}>
                {entry.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="studio-wide-button"
            disabled={planning || !from || !to}
            onClick={() => void findRoute()}
          >
            <Route size={14} aria-hidden /> {planning ? 'Finding route…' : 'Find route'}
          </button>
          <p className="studio-note">Routes by OpenStreetMap roads and paths (FOSSGIS OSRM). Search by Photon.</p>
        </div>
      )}
      {tab === 'record' && (
        <div className="journey-tab">
          <div className="record-status" aria-live="polite">
            <span className={`record-dot is-${recording}`} aria-hidden />
            {recording === 'idle' ? 'Not recording' : recording === 'recording' ? 'Recording' : 'Paused'} ·{' '}
            {recorded.length} points
            {recorded.length > 1 && ` · ${formatDistance(trackStats({ points: recorded }).distanceM)}`}
          </div>
          <div className="place-actions">
            {recording === 'recording' ? (
              <button
                type="button"
                onClick={() => {
                  stopWatch()
                  setRecording('paused')
                  setMessage('Recording paused.')
                }}
              >
                <Pause size={13} aria-hidden /> Pause
              </button>
            ) : (
              <button type="button" onClick={startWatch}>
                <Circle size={13} aria-hidden /> {recording === 'paused' ? 'Resume recording' : 'Start recording'}
              </button>
            )}
            <button
              type="button"
              disabled={recording === 'idle' && !recorded.length}
              onClick={() => void finishRecording()}
            >
              <Square size={13} aria-hidden /> Finish & save
            </button>
            <button
              type="button"
              disabled={!recorded.length}
              onClick={() => {
                if (!window.confirm('Discard this recording? It will be removed from this device.')) return
                stopWatch()
                setRecording('idle')
                setRecorded([])
                setMessage('Recording discarded.')
              }}
            >
              <Trash2 size={13} aria-hidden /> Discard
            </button>
          </div>
          <p className="studio-note">Records with this device’s GPS. Keep this page open while recording.</p>
        </div>
      )}

      {journeys.length > 0 && (
        <>
          <ul className="journey-list" aria-label="My activities">
            {journeys.map((journey) => {
              const stats = trackStats(journey.track)
              return (
                <li key={journey.id} data-journey={journey.kind}>
                  <span className="journey-swatch" style={{ background: journey.color }} aria-hidden />
                  <span className="journey-text">
                    <input
                      value={journey.name}
                      aria-label="Activity title"
                      onChange={(event) => update(journey.id, { name: event.target.value })}
                    />
                    <small>
                      {formatDistance(stats.distanceM)}
                      {stats.durationMs > 0 &&
                        ` · ${formatDuration(stats.durationMs)} · ${formatSpeed(stats.averageSpeed, journey.type)}`}
                      {journey.estimate && ` · est. ${formatDuration(journey.estimate.durationS * 1000)}`}
                      {stats.ascentM > 0 && ` · ↑${Math.round(stats.ascentM)} m`}
                    </small>
                  </span>
                  <span className="journey-actions">
                    <button
                      type="button"
                      aria-label={journey.visible ? `Hide ${journey.name}` : `Show ${journey.name}`}
                      aria-pressed={journey.visible}
                      disabled={!journey.visible && visibleCount >= MAX_VISIBLE_JOURNEYS}
                      title={
                        !journey.visible && visibleCount >= MAX_VISIBLE_JOURNEYS
                          ? 'Overlay up to four activities at once.'
                          : undefined
                      }
                      onClick={() => update(journey.id, { visible: !journey.visible })}
                    >
                      {journey.visible ? <Eye size={13} aria-hidden /> : <EyeOff size={13} aria-hidden />}
                    </button>
                    <button
                      type="button"
                      aria-label={`Replay ${journey.name}`}
                      onClick={() => {
                        update(journey.id, { visible: true })
                        onReplay({ journeyId: journey.id, fraction: 0 })
                        setPlaying(true)
                        fitTo(journey)
                      }}
                    >
                      <Play size={13} aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Download ${journey.name} as GPX`}
                      onClick={() =>
                        downloadBlob(
                          new Blob([trackToGpx({ ...journey.track, name: journey.name })], {
                            type: 'application/gpx+xml',
                          }),
                          `${journey.name.replace(/[^\w.-]+/g, '-').toLowerCase() || 'route'}.gpx`,
                        )
                      }
                    >
                      <Download size={13} aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${journey.name}`}
                      onClick={() => {
                        if (!window.confirm(`Delete “${journey.name}” from this device?`)) return
                        onJourneys((current) => current.filter((entry) => entry.id !== journey.id))
                        if (replay?.journeyId === journey.id) onReplay(null)
                        void deleteJourney(journey.id).catch(() => undefined)
                      }}
                    >
                      <Trash2 size={13} aria-hidden />
                    </button>
                  </span>
                  <span className="colour-row is-small" role="group" aria-label={`${journey.name} colour`}>
                    {ROUTE_COLOURS.map((colour) => (
                      <button
                        key={colour}
                        type="button"
                        aria-label={colour}
                        aria-pressed={journey.color === colour}
                        style={{ background: colour }}
                        onClick={() => update(journey.id, { color: colour })}
                      />
                    ))}
                  </span>
                </li>
              )
            })}
          </ul>
          <div className="studio-choice" role="group" aria-label="Route style">
            {POSTER_ROUTE_STYLES.map((style) => (
              <button
                key={style.id}
                type="button"
                aria-pressed={props.routeStyle === style.id}
                onClick={() => props.onRouteStyle(style.id)}
              >
                {style.label}
              </button>
            ))}
          </div>
          <label className="studio-field">
            <span>Line width {props.routeWidth.toFixed(1)} px</span>
            <input
              type="range"
              min={1}
              max={8}
              step={0.5}
              value={props.routeWidth}
              onChange={(event) => props.onRouteWidth(Number(event.target.value))}
              aria-label="Route line width"
            />
          </label>
        </>
      )}

      {replaying && replay && replayInfo && (
        <div className="replay-panel" aria-label="Activity playback">
          <div className="replay-head">
            <strong>{replaying.name}</strong>
            <small>
              {replayInfo.timed
                ? 'Replay the recorded timeline'
                : 'Route tour · illustrative progress, without recorded timing'}
            </small>
          </div>
          <div className="replay-controls">
            <button
              type="button"
              aria-label={playing ? 'Pause activity replay' : 'Play activity replay'}
              onClick={() => {
                if (!playing && replay.fraction >= 1) onReplay({ ...replay, fraction: 0 })
                setPlaying(!playing)
              }}
            >
              {playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />}
            </button>
            <input
              type="range"
              min={0}
              max={1000}
              value={Math.round(replay.fraction * 1000)}
              aria-label="Current replay time"
              onChange={(event) => {
                setPlaying(false)
                onReplay({ ...replay, fraction: Number(event.target.value) / 1000 })
              }}
            />
            <select
              value={speed}
              onChange={(event) => setSpeed(Number(event.target.value))}
              aria-label="Activity replay speed"
            >
              {[0.5, 1, 2, 4].map((value) => (
                <option key={value} value={value}>
                  {value}×
                </option>
              ))}
            </select>
          </div>
          <p className="studio-note" data-testid="replay-readout">
            {replayInfo.distance}
            {replayInfo.elapsed && ` · ${replayInfo.elapsed}`}
          </p>
          <div className="clip-options">
            <h4>
              <Film size={13} aria-hidden /> Make a journey clip
            </h4>
            <div className="studio-choice" role="group" aria-label="Clip shape">
              {(
                [
                  ['poster', 'Poster'],
                  ['square', '1:1'],
                  ['story', '9:16'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={clip.shape === id}
                  onClick={() => setClip({ ...clip, shape: id })}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="studio-choice" role="group" aria-label="Clip duration">
              {[5, 8, 12].map((seconds) => (
                <button
                  key={seconds}
                  type="button"
                  aria-pressed={clip.seconds === seconds}
                  onClick={() => setClip({ ...clip, seconds })}
                >
                  {seconds} s
                </button>
              ))}
            </div>
            <div className="studio-choice" role="group" aria-label="Clip format">
              {(
                [
                  ['webm', 'WebM'],
                  ['mp4', 'MP4'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={clip.format === id}
                  disabled={id === 'mp4' && !mp4Supported()}
                  title={id === 'mp4' && !mp4Supported() ? 'This browser cannot record MP4' : undefined}
                  onClick={() => setClip({ ...clip, format: id })}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="studio-wide-button"
              disabled={props.busy}
              onClick={() => props.onClip({ ...clip, journeyId: replaying.id })}
            >
              <Film size={14} aria-hidden /> Export activity clip
            </button>
          </div>
          <button
            type="button"
            className="studio-link"
            onClick={() => {
              setPlaying(false)
              onReplay(null)
            }}
          >
            Show complete activity
          </button>
        </div>
      )}
      {message && (
        <p className="studio-note" role="status">
          {message}
        </p>
      )}
    </div>
  )
}

export function mp4Supported() {
  return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('video/mp4')
}
