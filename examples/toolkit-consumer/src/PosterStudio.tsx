import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import {
  ArrowLeft,
  Bookmark,
  ChevronDown,
  Dices,
  Download,
  FileArchive,
  Layers3,
  Link2,
  Map as MapIcon,
  Orbit,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react'
import { downloadBlob } from '@pgmaps/geo-toolkit/export'
import {
  findPosterPreset,
  formatPosterCoordinates,
  LAYER_STACK_MODES,
  POSTER_FONTS,
  POSTER_LAYOUTS,
  POSTER_ORNAMENTS,
  POSTER_SIZE_CATEGORIES,
  POSTER_TITLE_POSITIONS,
  posterPresetsIn,
  type LayerStackMode,
  type PosterFontId,
  type PosterLayoutId,
  type PosterOrnament,
  type PosterRouteStyle,
  type PosterSizeCategory,
  type PosterTitlePosition,
} from '@pgmaps/geo-toolkit/poster'
import { POSTER_CITIES, SURPRISE_CITIES, zoneFromLongitude, type PosterCity } from './poster/cities'
import { buildPosterStyle, POSTER_SLICES, type PosterSlice } from './poster/posterStyle'
import { POSTER_THEMES, posterTheme } from './poster/themes'
import { PosterPreview, MOCKUPS, type Mockup } from './poster/PosterPreview'
import { LayerStage, STACK_DEFAULTS, type StackView } from './poster/LayerStage'
import {
  canvasBlob,
  centreSquare,
  renderPoster,
  renderSlice,
  renderStackPoster,
  type PaintSettings,
  type StackPosterSettings,
} from './poster/posterExport'
import { JourneyPanel, type ClipRequest } from './poster/JourneyPanel'
import { SkyPanel, defaultSky, resolveSky, type SkySettings } from './poster/SkyPanel'
import { loadJourneys, MAX_VISIBLE_JOURNEYS, searchPlaces, type Journey, type Place } from './poster/journeys'
import { type MarkSettings, type PinSettings } from './poster/marks'
import { renderClip } from './poster/clip'
import { renderHdPack, renderLayersPack } from './poster/packs'
import { loadSavedMaps, shareUrl, sharedState, storeSavedMaps, type SavedMap } from './poster/savedMaps'
import './poster/poster.css'

type TextColour = 'auto' | 'dark' | 'light'

interface Settings {
  cityId: string
  themeId: string
  title: string
  subtitle: string
  showTitle: boolean
  showCoordinates: boolean
  font: PosterFontId
  titlePosition: PosterTitlePosition
  textColour: TextColour
  backdrop: number
  placeLabels: boolean
  roadLabels: boolean
  poiLabels: boolean
  relief: boolean
  /** 0 standard, 1 fine, 2 finest: see PosterPreview's detail. */
  detail: number
  /** Degrees; tilt shows raised buildings when they're on. */
  pitch: number
  bearing: number
  buildings3d: boolean
  credit: boolean
  signature: string
  layout: PosterLayoutId
  mockup: Mockup
  category: PosterSizeCategory
  presetId: string
  greeting: string
  ornament: PosterOrnament
  accent: string
}

const INITIAL: Settings = {
  cityId: 'willow-bay',
  themeId: 'atlas',
  title: '',
  subtitle: '',
  showTitle: true,
  showCoordinates: true,
  font: 'modern-sans',
  titlePosition: 'bc',
  textColour: 'auto',
  backdrop: 0.7,
  placeLabels: false,
  roadLabels: false,
  poiLabels: false,
  relief: true,
  detail: 1,
  pitch: 0,
  bearing: 0,
  buildings3d: false,
  credit: true,
  signature: '',
  layout: 'gallery-mat',
  mockup: 'unframed',
  category: 'print',
  presetId: 'a3',
  greeting: 'Merry Christmas',
  ornament: 'bauble',
  accent: 'theme',
}

/** What a share link or a saved map holds. */
interface SharedPoster {
  settings: Partial<Settings>
  view?: { center: [number, number]; zoom: number }
  city?: PosterCity
  pin?: PinSettings | null
  sky?: SkySettings
}

const GREETINGS = ['Merry Christmas', 'Happy Holidays', 'Season’s Greetings', 'Happy New Year', 'Home for the holidays']
const DEDICATIONS = ['Where we met · Dec 25, 2026', 'Our home', 'Home for Christmas · 2026', 'Our favorite trip · 2026']
const ACCENTS = [
  { id: 'theme', label: 'Theme' },
  { id: '#b3261e', label: 'Holly red' },
  { id: '#1f6f4a', label: 'Pine green' },
  { id: '#b8892e', label: 'Gold' },
  { id: '#2a5d9f', label: 'Winter blue' },
]

function initialState(): { settings: Settings; shared: SharedPoster | null } {
  const params = new URLSearchParams(window.location.search)
  const shared = sharedState<SharedPoster>() as SharedPoster | null
  const city = POSTER_CITIES.find((entry) => entry.id === params.get('city'))
  const theme = POSTER_THEMES.find((entry) => entry.id === params.get('theme'))
  const preset = findPosterPreset(params.get('size') ?? '')
  const layout = POSTER_LAYOUTS.find((entry) => entry.id === params.get('layout'))
  return {
    settings: {
      ...INITIAL,
      ...(city ? { cityId: city.id } : {}),
      ...(theme ? { themeId: theme.id } : {}),
      ...(preset ? { presetId: preset.id, category: preset.category } : {}),
      ...(layout ? { layout: layout.id } : {}),
      ...(shared?.settings ?? {}),
    },
    shared,
  }
}

function Section({
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  title: string
  summary?: string
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <section className={`studio-section${open ? ' is-open' : ''}`}>
      <button type="button" className="studio-section-head" aria-expanded={open} onClick={onToggle}>
        <span>{title}</span>
        {summary && <small>{summary}</small>}
        <ChevronDown size={15} aria-hidden />
      </button>
      {open && <div className="studio-section-body">{children}</div>}
    </section>
  )
}

/** Zoom levels the OpenMapTiles data starts carrying buildings and points of interest at. */
const BUILDINGS_ZOOM = 13
const POI_ZOOM = 14
const STREET_ZOOM = 15

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="studio-toggle">
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  )
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: readonly { id: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div className="studio-choice" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" aria-pressed={value === option.id} onClick={() => onChange(option.id)}>
          {option.label}
        </button>
      ))}
    </div>
  )
}

function slug(text: string) {
  return (
    text
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'map'
  )
}

export default function PosterStudio() {
  const [{ settings: initialSettings, shared }] = useState(initialState)
  const [settings, setSettings] = useState(initialSettings)
  const update = useCallback((patch: Partial<Settings>) => setSettings((current) => ({ ...current, ...patch })), [])
  const [open, setOpen] = useState<string>('style')
  const [mode, setMode] = useState<'poster' | 'layers'>('poster')
  const [map, setMap] = useState<MapLibreMap | null>(null)
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 })
  const [customCity, setCustomCity] = useState<PosterCity | null>(shared?.city ?? null)
  const city =
    (settings.cityId === customCity?.id ? customCity : null) ??
    POSTER_CITIES.find((entry) => entry.id === settings.cityId) ??
    POSTER_CITIES[0]
  const startView = shared?.view ?? { center: city.center, zoom: city.zoom }
  const [view, setView] = useState(startView)
  const initialView = useRef({ center: startView.center, zoom: startView.zoom + (shared?.view ? 0 : settings.detail) })
  const theme = posterTheme(settings.themeId)
  const preset = findPosterPreset(settings.presetId) ?? posterPresetsIn(settings.category)[0]
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)

  // Pins, journeys and the sky.
  const [pin, setPin] = useState<PinSettings | null>(shared?.pin ?? null)
  const [journeys, setJourneys] = useState<Journey[]>([])
  const [routeStyle, setRouteStyle] = useState<PosterRouteStyle>('solid')
  const [routeWidth, setRouteWidth] = useState(3)
  const [replay, setReplay] = useState<{ journeyId: string; fraction: number } | null>(null)
  const [sky, setSky] = useState<SkySettings>(() => shared?.sky ?? defaultSky(city.timeZone))
  const updateSky = useCallback((patch: Partial<SkySettings>) => setSky((current) => ({ ...current, ...patch })), [])
  useEffect(() => {
    loadJourneys()
      .then((saved) => {
        let shown = 0
        setJourneys(
          saved.map((journey) => ({ ...journey, visible: journey.visible && shown++ < MAX_VISIBLE_JOURNEYS })),
        )
      })
      .catch(() => undefined)
  }, [])

  // City search and saved maps.
  const [cityQuery, setCityQuery] = useState('')
  const [cityResults, setCityResults] = useState<Place[]>([])
  const [savedMaps, setSavedMaps] = useState(() => loadSavedMaps<SharedPoster>())
  const [shareLink, setShareLink] = useState<string | null>(null)

  // Deconstruct state.
  const [stack, setStack] = useState<StackView>(STACK_DEFAULTS)
  const [visible, setVisible] = useState<Set<PosterSlice['id']>>(() => new Set(POSTER_SLICES.map((slice) => slice.id)))
  const [images, setImages] = useState<Partial<Record<PosterSlice['id'], string>>>({})
  const [captureStatus, setCaptureStatus] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<PosterSlice['id'] | null>(null)
  const [stackLabels, setStackLabels] = useState(true)

  const style = useMemo(
    () =>
      buildPosterStyle({
        source: city.source,
        theme,
        placeLabels: settings.placeLabels,
        roadLabels: settings.roadLabels,
        poiLabels: settings.poiLabels,
        relief: settings.relief,
        buildings3d: settings.buildings3d,
      }),
    [
      city.source,
      theme,
      settings.placeLabels,
      settings.roadLabels,
      settings.poiLabels,
      settings.relief,
      settings.buildings3d,
    ],
  )

  const coordinates = formatPosterCoordinates(view.center[1], view.center[0])
  const title = settings.showTitle ? settings.title.trim() || city.name : ''
  const subtitle = settings.showTitle ? settings.subtitle.trim() || city.subtitle : ''
  const credit = settings.credit
    ? city.source === 'openfreemap'
      ? '© OpenStreetMap contributors'
      : 'Willow Bay · fictional'
    : ''
  const signature = [settings.signature.trim(), credit].filter(Boolean).join(' · ')
  const holiday = settings.layout === 'holiday-card'
  const framed = settings.layout === 'gallery-mat' || settings.layout === 'fine-art' || holiday
  const textColour =
    settings.textColour === 'dark' ? '#1b1d20' : settings.textColour === 'light' ? '#f5f3ee' : theme.text
  const paperForText =
    settings.textColour === 'dark' && !framed
      ? '#f7f5f0'
      : settings.textColour === 'light' && !framed
        ? '#15171a'
        : theme.paper
  const accent = settings.accent === 'theme' ? theme.text : settings.accent
  const paint: PaintSettings = useMemo(
    () => ({
      layout: settings.layout,
      colors: {
        paper: framed || settings.layout === 'minimal-fade' ? theme.paper : paperForText,
        text: textColour,
        muted: settings.textColour === 'auto' ? theme.muted : textColour,
        accent,
      },
      content: {
        title,
        subtitle,
        coordinates: settings.showCoordinates ? coordinates : '',
        signature,
        greeting: holiday ? settings.greeting : '',
      },
      font: settings.font,
      titlePosition: settings.titlePosition,
      backdrop: settings.backdrop,
      ornament: settings.ornament,
    }),
    [
      settings.layout,
      settings.font,
      settings.titlePosition,
      settings.backdrop,
      settings.showCoordinates,
      settings.textColour,
      settings.greeting,
      settings.ornament,
      holiday,
      framed,
      theme,
      paperForText,
      textColour,
      accent,
      title,
      subtitle,
      coordinates,
      signature,
    ],
  )

  const resolved = useMemo(() => resolveSky(sky, view.center, city.timeZone), [sky, view.center, city.timeZone])
  const visibleJourneys = useMemo(() => journeys.filter((journey) => journey.visible), [journeys])
  const marks: MarkSettings = useMemo(
    () => ({
      pin,
      journeys: visibleJourneys,
      routeStyle,
      routeWidth,
      replay,
      sun: sky.light ? resolved.sun : null,
      lightStrength: sky.lightStrength,
      weather: resolved.weather,
      weatherStrength: sky.weatherStrength,
      paper: theme.paper,
    }),
    [
      pin,
      visibleJourneys,
      routeStyle,
      routeWidth,
      replay,
      sky.light,
      sky.lightStrength,
      sky.weatherStrength,
      resolved,
      theme.paper,
    ],
  )

  // Switching city moves the live map and the sky to its time zone.
  const previousCity = useRef(city.id)
  useEffect(() => {
    if (!map || previousCity.current === city.id) return
    previousCity.current = city.id
    map.jumpTo({ center: city.center, zoom: city.zoom + settings.detail })
    setView({ center: city.center, zoom: city.zoom + settings.detail })
  }, [city, map]) // eslint-disable-line react-hooks/exhaustive-deps

  // Tilt and bearing follow the sliders, and the sliders follow the map's own rotate and tilt gestures.
  useEffect(() => {
    if (!map) return
    if (Math.abs(map.getPitch() - settings.pitch) > 0.5 || Math.abs(map.getBearing() - settings.bearing) > 0.5)
      map.jumpTo({ pitch: settings.pitch, bearing: settings.bearing })
  }, [map, settings.pitch, settings.bearing])
  useEffect(() => {
    if (!map) return
    const sync = () => update({ pitch: Math.round(map.getPitch()), bearing: Math.round(map.getBearing()) })
    map.on('pitchend', sync)
    map.on('rotateend', sync)
    return () => {
      map.off('pitchend', sync)
      map.off('rotateend', sync)
    }
  }, [map, update])

  // The city search.
  useEffect(() => {
    if (cityQuery.trim().length < 3) {
      setCityResults([])
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searchPlaces(cityQuery, { cities: true, signal: controller.signal })
        .then(setCityResults)
        .catch(() => setCityResults([]))
    }, 350)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [cityQuery])

  const goToCity = (next: PosterCity) => {
    if (next.id !== settings.cityId) {
      setCustomCity(POSTER_CITIES.some((entry) => entry.id === next.id) ? customCity : next)
      update({ cityId: next.id, title: '', subtitle: settings.layout === 'holiday-card' ? settings.subtitle : '' })
      setSky((current) => ({
        ...current,
        ...defaultSky(next.timeZone),
        light: current.light,
        weather: current.weather,
      }))
    }
  }

  const onMoveEnd = useCallback((center: [number, number], zoom: number) => setView({ center, zoom }), [])

  const waitForStyle = useCallback(async (target: MapLibreMap) => {
    if (target.isStyleLoaded() && target.areTilesLoaded()) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 15_000)
      target.once('idle', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }, [])

  // Capture the six slices whenever the layers view opens or what they show changes.
  const framing = `${view.center[0]},${view.center[1]},${view.zoom}`
  const plateShape = stack.shape
  useEffect(() => {
    if (mode !== 'layers' || !map || mapSize.width < 2) return
    const controller = new AbortController()
    const urls: string[] = []
    let cancelled = false
    void (async () => {
      try {
        setCaptureStatus('Preparing the city layers…')
        await waitForStyle(map)
        const scale = Math.min(2, 1400 / mapSize.width)
        const width = Math.round(mapSize.width * scale)
        const height = Math.round(mapSize.height * scale)
        for (const [index, slice] of POSTER_SLICES.entries()) {
          setCaptureStatus(`Slicing layer ${index + 1} of ${POSTER_SLICES.length}: ${slice.title}`)
          const canvas = await renderSlice(map, slice.id, width, height, mapSize.width, controller.signal)
          const url = URL.createObjectURL(await canvasBlob(plateShape === 'circle' ? centreSquare(canvas) : canvas))
          urls.push(url)
          if (cancelled) return
          setImages((current) => ({ ...current, [slice.id]: url }))
        }
        setCaptureStatus(null)
      } catch (error) {
        if (!cancelled) setCaptureStatus(error instanceof Error ? error.message : 'Could not prepare the city layers')
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
      // Keep showing the old plates until the new ones arrive, then release them.
      setTimeout(() => urls.forEach((url) => URL.revokeObjectURL(url)), 30_000)
    }
    // The slices also depend on the map's style and framing.
  }, [mode, map, style, framing, mapSize.width, mapSize.height, plateShape, waitForStyle])

  const slices = POSTER_SLICES.filter((slice) => visible.has(slice.id))
  const previewFrameWidth = mapSize.width / 2 ** settings.detail
  const baseName = `${slug(city.id)}-${theme.id}`
  const stackSettings: StackPosterSettings = {
    mode: stack.mode,
    shape: stack.shape,
    spread: stack.spread,
    tilt: stack.tilt,
    rotate: stack.rotate,
    slices,
    theme,
    title,
    subtitle,
    coordinates: settings.showCoordinates ? coordinates : '',
    signature,
    font: settings.font,
    labels: stackLabels,
  }

  /** Run one export at a time; errors become the status message. */
  const run = async (job: (signal: AbortSignal) => Promise<void>) => {
    if (!map || busy) return
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setMessage(null)
    try {
      await job(controller.signal)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        setMessage(error instanceof Error ? error.message : 'Export failed')
    } finally {
      setBusy(null)
    }
  }

  const exportPng = () =>
    run(async (signal) => {
      if (!map) return
      const filename = `${baseName}-${mode === 'layers' ? `layers-${stack.mode}-` : ''}${preset.id}.png`
      let canvas: HTMLCanvasElement
      if (mode === 'layers') {
        if (!slices.length) throw new Error('Select at least one layer to export')
        canvas = await renderStackPoster(
          map,
          preset,
          stackSettings,
          mapSize.width,
          mapSize.height,
          (done, total) => setBusy(done < total ? `Rendering layer ${done + 1} of ${total}…` : 'Composing…'),
          signal,
        )
      } else {
        setBusy(`Rendering ${preset.width} × ${preset.height} px…`)
        const result = await renderPoster(map, preset, paint, {
          grain: theme.grain ?? 0,
          previewMapWidth: mapSize.width,
          previewFrameWidth,
          marks,
          bearing: settings.bearing,
          signal,
        })
        canvas = result.canvas
        if (!result.complete) setMessage('Some map tiles were slow; the export used what had loaded.')
      }
      setBusy('Encoding PNG…')
      const blob = await canvasBlob(canvas)
      downloadBlob(blob, filename)
      setMessage((current) => current ?? `Saved ${filename} (${preset.width} × ${preset.height} px)`)
      document.body.dataset.posterExport = JSON.stringify({
        filename,
        width: canvas.width,
        height: canvas.height,
        bytes: blob.size,
      })
    })

  const exportZip = () =>
    run(async (signal) => {
      if (!map) return
      let blob: Blob
      let filename: string
      if (mode === 'layers') {
        if (!slices.length) throw new Error('Select at least one layer to export')
        filename = `${baseName}-layers.zip`
        blob = await renderLayersPack(map, preset, stackSettings, mapSize.width, mapSize.height, {
          baseName,
          credit,
          onProgress: setBusy,
          signal,
        })
      } else {
        filename = `${baseName}-hd-pack.zip`
        blob = await renderHdPack(map, preset.width / preset.height, paint, {
          grain: theme.grain ?? 0,
          previewMapWidth: mapSize.width,
          previewFrameWidth,
          marks,
          bearing: settings.bearing,
          signal,
          baseName,
          credit,
          onProgress: setBusy,
        })
      }
      downloadBlob(blob, filename)
      setMessage(`Saved ${filename} (${(blob.size / 1_048_576).toFixed(1)} MB)`)
      document.body.dataset.posterZip = JSON.stringify({ filename, bytes: blob.size })
    })

  const exportClip = (request: ClipRequest) =>
    run(async (signal) => {
      if (!map) return
      setBusy('Rendering your journey…')
      const journey = journeys.find((entry) => entry.id === request.journeyId)
      const clipMarks = {
        ...marks,
        journeys: journey && !journey.visible ? [...marks.journeys, journey] : marks.journeys,
      }
      const { blob, width, height } = await renderClip(map, {
        ...request,
        posterRatio: preset.width / preset.height,
        paint,
        grain: theme.grain ?? 0,
        marks: clipMarks,
        previewMapWidth: mapSize.width,
        previewFrameWidth,
        bearing: settings.bearing,
        onProgress: (fraction) => setBusy(`Rendering clip ${Math.round(fraction * 100)}%`),
        signal,
      })
      const extension = blob.type.includes('mp4') ? 'mp4' : 'webm'
      const filename = `${baseName}-${slug(journey?.name ?? 'journey')}-${request.shape}.${extension}`
      downloadBlob(blob, filename)
      setMessage(`Saved ${filename} (${width} × ${height}, ${request.seconds} s)`)
      document.body.dataset.posterClip = JSON.stringify({ filename, width, height, bytes: blob.size, type: blob.type })
    })

  const currentShare = (): SharedPoster => ({
    settings,
    view: map ? { center: map.getCenter().toArray() as [number, number], zoom: map.getZoom() } : view,
    ...(customCity && settings.cityId === customCity.id ? { city: customCity } : {}),
    pin,
    sky,
  })

  const saveMap = () =>
    run(async (signal) => {
      if (!map) return
      setBusy('Saving on this device…')
      const thumbWidth = 240
      const thumb = { width: thumbWidth, height: Math.round(thumbWidth / (preset.width / preset.height)) }
      const { canvas } = await renderPoster(map, thumb, paint, {
        grain: 0,
        previewMapWidth: mapSize.width,
        previewFrameWidth,
        marks,
        bearing: settings.bearing,
        signal,
      })
      const entry: SavedMap<SharedPoster> = {
        id: `m-${Date.now().toString(36)}`,
        name: `${title || city.name} · ${theme.label}`,
        savedAt: Date.now(),
        thumbnail: canvas.toDataURL('image/png'),
        state: currentShare(),
      }
      const next = [entry, ...savedMaps]
      setSavedMaps(next)
      setMessage(
        storeSavedMaps(next)
          ? 'Saved to My maps on this device.'
          : 'Device storage is full: the map is kept for this visit only.',
      )
    })

  const openSaved = (entry: SavedMap<SharedPoster>) => {
    const state = entry.state
    if (state.city) setCustomCity(state.city)
    setSettings({ ...INITIAL, ...state.settings })
    if (state.pin !== undefined) setPin(state.pin)
    if (state.sky) setSky(state.sky)
    if (state.view && map) {
      previousCity.current = state.settings.cityId ?? previousCity.current
      map.jumpTo({ center: state.view.center, zoom: state.view.zoom })
      setView(state.view)
    }
    setMessage(`Opened “${entry.name}” from My maps.`)
  }

  const surprise = () => {
    const pool = [...POSTER_CITIES.filter((entry) => entry.source === 'openfreemap'), ...SURPRISE_CITIES].filter(
      (entry) => entry.id !== city.id,
    )
    goToCity(pool[Math.floor(Math.random() * pool.length)])
  }

  const presets = posterPresetsIn(settings.category)
  const tallScreen = settings.category === 'wallpaper' && preset.width / preset.height < 0.6
  const layoutLabel = POSTER_LAYOUTS.find((entry) => entry.id === settings.layout)?.label

  return (
    <div className="studio" data-theme-dark={theme.dark || undefined}>
      <aside className="studio-panel" aria-label="Poster settings">
        <header className="studio-head">
          <a href="/" className="studio-back">
            <ArrowLeft size={15} aria-hidden /> Atlas
          </a>
          <h1>City poster studio</h1>
          <p>Frame a city, style it, export prints, wallpapers and social images, or pull it apart into six layers.</p>
        </header>

        <div className="studio-mode" role="tablist" aria-label="Studio view">
          <button type="button" role="tab" aria-selected={mode === 'poster'} onClick={() => setMode('poster')}>
            <MapIcon size={14} aria-hidden /> Poster
          </button>
          <button type="button" role="tab" aria-selected={mode === 'layers'} onClick={() => setMode('layers')}>
            <Layers3 size={14} aria-hidden /> 6 layers
          </button>
        </div>

        <Section
          title="1. City & theme"
          summary={`${city.name} · ${theme.label}`}
          open={open === 'style'}
          onToggle={() => setOpen(open === 'style' ? '' : 'style')}
        >
          <label className="studio-field">
            <span>City</span>
            <select
              value={city.id}
              onChange={(event) => {
                const next = [...POSTER_CITIES, ...(customCity ? [customCity] : [])].find(
                  (entry) => entry.id === event.target.value,
                )
                if (next) goToCity(next)
              }}
              aria-label="City"
            >
              {POSTER_CITIES.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                  {entry.source === 'willow-bay' ? ' (offline sample)' : ''}
                </option>
              ))}
              {customCity && <option value={customCity.id}>{customCity.name}</option>}
            </select>
          </label>
          <div className="place-search">
            <label className="studio-field">
              <span>
                <Search size={11} aria-hidden /> Search any city
              </span>
              <input
                value={cityQuery}
                placeholder="Kyoto, Lisbon, Valparaíso…"
                onChange={(event) => setCityQuery(event.target.value)}
                aria-label="Search cities"
              />
            </label>
            {cityResults.length > 0 && (
              <ul className="place-results" role="listbox" aria-label="City suggestions">
                {cityResults.map((place, index) => (
                  <li key={`${place.label}-${index}`}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      onClick={() => {
                        const next: PosterCity = {
                          id: `place-${slug(place.label)}`,
                          name: place.name,
                          subtitle: place.label.split(', ').slice(1).join(', ') || place.country || '',
                          center: place.center,
                          zoom: 11.8,
                          source: 'openfreemap',
                          timeZone: zoneFromLongitude(place.center[0]),
                          approximateZone: true,
                        }
                        setCityQuery('')
                        setCityResults([])
                        goToCity(next)
                        if (place.bounds && map) {
                          const [west, south, east, north] = place.bounds
                          map.fitBounds(
                            [
                              [west, south],
                              [east, north],
                            ],
                            {
                              duration: 0,
                              maxZoom: 13 + settings.detail,
                              padding: map.getContainer().clientWidth * 0.04,
                            },
                          )
                        }
                      }}
                    >
                      {place.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="theme-grid" role="group" aria-label="Theme">
            {POSTER_THEMES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={entry.id === theme.id}
                onClick={() => update({ themeId: entry.id })}
                className="theme-card"
              >
                <span className="theme-swatches" aria-hidden>
                  {[entry.land, entry.water, entry.roadMajor, entry.roadMotorway].map((colour, index) => (
                    <i key={index} style={{ background: colour }} />
                  ))}
                </span>
                <strong>{entry.label}</strong>
                <small>{entry.tagline}</small>
              </button>
            ))}
          </div>
          <Choice<'0' | '1' | '2'>
            label="Street detail"
            value={String(settings.detail) as '0' | '1' | '2'}
            options={[
              { id: '0', label: 'Standard' },
              { id: '1', label: 'Fine' },
              { id: '2', label: 'Finest' },
            ]}
            onChange={(value) => {
              const detail = Number(value)
              // Keep the same area in the frame: twice the layout size is one zoom level more.
              map?.setZoom(map.getZoom() + detail - settings.detail)
              update({ detail })
            }}
          />
          <Toggle label="Relief shading" checked={settings.relief} onChange={(relief) => update({ relief })} />
          <Toggle
            label="Place names"
            checked={settings.placeLabels}
            onChange={(placeLabels) => update({ placeLabels })}
          />
          <Toggle label="Road names" checked={settings.roadLabels} onChange={(roadLabels) => update({ roadLabels })} />
          <Toggle
            label="Points of interest"
            checked={settings.poiLabels}
            onChange={(poiLabels) => update({ poiLabels })}
          />
          {settings.poiLabels && view.zoom < POI_ZOOM && (
            <p className="studio-note">
              Points of interest show from neighbourhood level.{' '}
              <button type="button" className="studio-link" onClick={() => map?.jumpTo({ zoom: POI_ZOOM + 0.5 })}>
                Zoom in
              </button>
            </p>
          )}
          <button
            type="button"
            className="studio-link"
            onClick={() => update({ placeLabels: false, roadLabels: false, poiLabels: false })}
          >
            Clean wall art (hide all labels)
          </button>
          <h3 className="studio-subhead">
            <Orbit size={13} aria-hidden /> Perspective
          </h3>
          <label className="studio-field">
            <span>Tilt {settings.pitch}°</span>
            <input
              type="range"
              min={0}
              max={60}
              value={settings.pitch}
              onChange={(event) => update({ pitch: Number(event.target.value) })}
              aria-label="Map tilt"
            />
          </label>
          <label className="studio-field">
            <span>Rotation {settings.bearing}°</span>
            <input
              type="range"
              min={-180}
              max={180}
              value={settings.bearing}
              onChange={(event) => update({ bearing: Number(event.target.value) })}
              aria-label="Map rotation"
            />
          </label>
          <Toggle
            label="3D buildings"
            checked={settings.buildings3d}
            onChange={(buildings3d) => {
              // The map data has buildings from zoom 13: at a whole-city framing there's nothing to raise.
              if (buildings3d && map && map.getZoom() < BUILDINGS_ZOOM) map.jumpTo({ zoom: STREET_ZOOM })
              update({ buildings3d, ...(buildings3d && settings.pitch < 20 ? { pitch: 50 } : {}) })
            }}
          />
          {settings.buildings3d && view.zoom < BUILDINGS_ZOOM && (
            <p className="studio-note">
              Buildings appear from street level.{' '}
              <button type="button" className="studio-link" onClick={() => map?.jumpTo({ zoom: STREET_ZOOM })}>
                Zoom in
              </button>
            </p>
          )}
          {(settings.pitch !== 0 || settings.bearing !== 0) && (
            <button type="button" className="studio-link" onClick={() => update({ pitch: 0, bearing: 0 })}>
              <RotateCcw size={11} aria-hidden /> Reset view and angle
            </button>
          )}
        </Section>

        <Section
          title="2. Title"
          summary={title || 'No title'}
          open={open === 'title'}
          onToggle={() => setOpen(open === 'title' ? '' : 'title')}
        >
          <Toggle label="Show title" checked={settings.showTitle} onChange={(showTitle) => update({ showTitle })} />
          <label className="studio-field">
            <span>Title</span>
            <input
              value={settings.title}
              maxLength={60}
              placeholder={city.name}
              onChange={(event) => update({ title: event.target.value })}
            />
          </label>
          <label className="studio-field">
            <span>Subtitle or dedication</span>
            <input
              value={settings.subtitle}
              maxLength={80}
              placeholder={city.subtitle}
              onChange={(event) => update({ subtitle: event.target.value })}
            />
          </label>
          <Toggle
            label="Coordinates"
            checked={settings.showCoordinates}
            onChange={(showCoordinates) => update({ showCoordinates })}
          />
          <Choice label="Font" value={settings.font} options={POSTER_FONTS} onChange={(font) => update({ font })} />
          {settings.layout === 'full-bleed' && (
            <>
              <div className="title-grid" role="group" aria-label="Title position">
                {POSTER_TITLE_POSITIONS.map((position) => (
                  <button
                    key={position.id}
                    type="button"
                    title={position.label}
                    aria-label={position.label}
                    aria-pressed={settings.titlePosition === position.id}
                    onClick={() => update({ titlePosition: position.id })}
                  >
                    <i />
                  </button>
                ))}
              </div>
              <Choice<TextColour>
                label="Text colour"
                value={settings.textColour}
                options={[
                  { id: 'auto', label: 'Auto' },
                  { id: 'dark', label: 'Dark' },
                  { id: 'light', label: 'Light' },
                ]}
                onChange={(textColour) => update({ textColour })}
              />
              <label className="studio-field">
                <span>Backdrop {Math.round(settings.backdrop * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(settings.backdrop * 100)}
                  onChange={(event) => update({ backdrop: Number(event.target.value) / 100 })}
                  aria-label="Backdrop strength"
                />
              </label>
            </>
          )}
          <label className="studio-field">
            <span>Signature</span>
            <input
              value={settings.signature}
              maxLength={40}
              placeholder="Your name or studio (optional)"
              onChange={(event) => update({ signature: event.target.value })}
            />
          </label>
          <Toggle label="Map credit" checked={settings.credit} onChange={(credit) => update({ credit })} />
        </Section>

        {mode === 'poster' ? (
          <Section
            title="3. Layout & frame"
            summary={layoutLabel}
            open={open === 'layout'}
            onToggle={() => setOpen(open === 'layout' ? '' : 'layout')}
          >
            <div className="layout-grid" role="group" aria-label="Poster layout">
              {POSTER_LAYOUTS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={settings.layout === entry.id}
                  onClick={() =>
                    update({
                      layout: entry.id,
                      ...(entry.id === 'fine-art' ? { font: 'editorial-serif' as const } : {}),
                      ...(entry.id === 'holiday-card' && !settings.subtitle ? { subtitle: DEDICATIONS[0] } : {}),
                    })
                  }
                >
                  <strong>{entry.label}</strong>
                  <small>{entry.description}</small>
                </button>
              ))}
            </div>
            {holiday && (
              <div className="journey-panel" aria-label="Holiday card">
                <label className="studio-field">
                  <span>Greeting</span>
                  <input
                    value={settings.greeting}
                    maxLength={48}
                    list="holiday-greetings"
                    onChange={(event) => update({ greeting: event.target.value })}
                    aria-label="Holiday card greeting"
                  />
                  <datalist id="holiday-greetings">
                    {GREETINGS.map((greeting) => (
                      <option key={greeting} value={greeting} />
                    ))}
                  </datalist>
                </label>
                <div className="studio-choice" role="group" aria-label="Gift note">
                  {DEDICATIONS.map((dedication) => (
                    <button
                      key={dedication}
                      type="button"
                      aria-pressed={settings.subtitle === dedication}
                      onClick={() => update({ subtitle: dedication })}
                    >
                      {dedication.split(' · ')[0]}
                    </button>
                  ))}
                </div>
                <Choice<PosterOrnament>
                  label="Gift ornament"
                  value={settings.ornament}
                  options={POSTER_ORNAMENTS}
                  onChange={(ornament) => update({ ornament })}
                />
                <Choice
                  label="Card colour"
                  value={settings.accent}
                  options={ACCENTS}
                  onChange={(value) => update({ accent: value })}
                />
                <button type="button" className="studio-wide-button" onClick={surprise}>
                  <Dices size={14} aria-hidden /> Roll a surprise city
                </button>
              </div>
            )}
            <Choice
              label="Frame preview"
              value={settings.mockup}
              options={MOCKUPS}
              onChange={(mockup) => update({ mockup })}
            />
          </Section>
        ) : (
          <Section
            title="3. Layers"
            summary={`${LAYER_STACK_MODES.find((entry) => entry.id === stack.mode)?.label} · ${slices.length}/6`}
            open={open === 'layout'}
            onToggle={() => setOpen(open === 'layout' ? '' : 'layout')}
          >
            <Choice<LayerStackMode>
              label="Arrangement"
              value={stack.mode}
              options={LAYER_STACK_MODES}
              onChange={(mode) => setStack((current) => ({ ...current, mode }))}
            />
            <Choice<'plate' | 'circle'>
              label="Plate shape"
              value={stack.shape}
              options={[
                { id: 'plate', label: 'Plate' },
                { id: 'circle', label: 'Circle' },
              ]}
              onChange={(shape) => setStack((current) => ({ ...current, shape }))}
            />
            <label className="studio-field">
              <span>Spread {Math.round(stack.spread * 100)}%</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(stack.spread * 100)}
                onChange={(event) => setStack((current) => ({ ...current, spread: Number(event.target.value) / 100 }))}
                aria-label="Layer spread"
              />
            </label>
            <div className="stack-actions">
              <button
                type="button"
                aria-pressed={stack.spin}
                disabled={stack.mode === 'unfold'}
                onClick={() => setStack((current) => ({ ...current, spin: !current.spin }))}
              >
                <Orbit size={14} aria-hidden /> Spin
              </button>
              <button
                type="button"
                onClick={() => setStack((current) => ({ ...STACK_DEFAULTS, mode: current.mode, shape: current.shape }))}
              >
                <RotateCcw size={14} aria-hidden /> Reset angle
              </button>
            </div>
            <ul className="slice-list" aria-label="Layers">
              {[...POSTER_SLICES].reverse().map((slice) => (
                <li key={slice.id} onMouseEnter={() => setHighlight(slice.id)} onMouseLeave={() => setHighlight(null)}>
                  <label>
                    <input
                      type="checkbox"
                      checked={visible.has(slice.id)}
                      onChange={(event) =>
                        setVisible((current) => {
                          const next = new Set(current)
                          if (event.target.checked) next.add(slice.id)
                          else next.delete(slice.id)
                          return next
                        })
                      }
                    />
                    <b>{slice.index}</b>
                    <span>
                      {slice.title}
                      <small>{slice.summary}</small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <Toggle label="Layer captions" checked={stackLabels} onChange={setStackLabels} />
          </Section>
        )}

        {mode === 'poster' && (
          <>
            <Section
              title="4. Pins & journeys"
              summary={
                [pin ? 'Pin' : '', journeys.length ? `${visibleJourneys.length}/${journeys.length} routes` : '']
                  .filter(Boolean)
                  .join(' · ') || 'None'
              }
              open={open === 'journeys'}
              onToggle={() => setOpen(open === 'journeys' ? '' : 'journeys')}
            >
              <JourneyPanel
                map={map}
                detail={settings.detail}
                center={view.center}
                pinColour={theme.dark ? theme.text : '#c8323c'}
                pin={pin}
                onPin={setPin}
                journeys={journeys}
                onJourneys={setJourneys}
                routeStyle={routeStyle}
                onRouteStyle={setRouteStyle}
                routeWidth={routeWidth}
                onRouteWidth={setRouteWidth}
                replay={replay}
                onReplay={setReplay}
                onClip={(request) => void exportClip(request)}
                busy={!!busy}
              />
            </Section>
            <Section
              title="5. Sun, moon & weather"
              summary={
                [sky.light ? 'Light' : '', sky.weather !== 'off' ? resolved.weather : ''].filter(Boolean).join(' · ') ||
                'Off'
              }
              open={open === 'sky'}
              onToggle={() => setOpen(open === 'sky' ? '' : 'sky')}
            >
              <SkyPanel
                sky={sky}
                onSky={updateSky}
                center={view.center}
                timeZone={city.timeZone}
                approximateZone={city.approximateZone}
                resolved={resolved}
              />
            </Section>
          </>
        )}

        <Section
          title={mode === 'poster' ? '6. Size & export' : '4. Size & export'}
          summary={`${preset.label} · ${preset.width} × ${preset.height}`}
          open={open === 'export'}
          onToggle={() => setOpen(open === 'export' ? '' : 'export')}
        >
          <Choice<PosterSizeCategory>
            label="Export category"
            value={settings.category}
            options={POSTER_SIZE_CATEGORIES}
            onChange={(category) => update({ category, presetId: posterPresetsIn(category)[0].id })}
          />
          <div className="preset-list" role="radiogroup" aria-label="Output size">
            {presets.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={entry.id === preset.id}
                onClick={() => update({ presetId: entry.id })}
              >
                <span
                  className="preset-shape"
                  style={{ aspectRatio: `${entry.width} / ${entry.height}` }}
                  aria-hidden
                />
                <span>
                  <strong>{entry.label}</strong>
                  <small>
                    {entry.spec} · {entry.width} × {entry.height}
                  </small>
                </span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="studio-wide-button"
            disabled={!map || !!busy}
            onClick={() => void exportZip()}
          >
            <FileArchive size={14} aria-hidden />{' '}
            {mode === 'layers' ? 'Download 6-layer ZIP' : 'Download HD pack (ZIP)'}
          </button>
          <p className="studio-note">
            {mode === 'layers'
              ? 'Each selected layer as its own PNG, plus two composition posters with the same layers.'
              : 'A 4096 px master at this ratio, four social sizes and two wallpapers.'}
          </p>
          <div className="place-actions">
            <button type="button" onClick={() => setShareLink(shareUrl(currentShare()))}>
              <Link2 size={13} aria-hidden /> Share link
            </button>
            <button type="button" disabled={!map || !!busy} onClick={() => void saveMap()}>
              <Bookmark size={13} aria-hidden /> Save to My maps
            </button>
          </div>
          {shareLink && (
            <label className="studio-field">
              <span>Viewing link (select to copy)</span>
              <input
                readOnly
                value={shareLink}
                onFocus={(event) => {
                  event.target.select()
                  void navigator.clipboard?.writeText(shareLink).then(
                    () => setMessage('Viewing link copied.'),
                    () => undefined,
                  )
                }}
                aria-label="Viewing link"
              />
            </label>
          )}
          {savedMaps.length > 0 && (
            <ul className="saved-maps" aria-label="My maps">
              {savedMaps.map((entry) => (
                <li key={entry.id}>
                  <button type="button" onClick={() => openSaved(entry)} aria-label={`Open ${entry.name}`}>
                    <img src={entry.thumbnail} alt="" />
                    <span>
                      {entry.name}
                      <small>{new Date(entry.savedAt).toLocaleDateString()}</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${entry.name}`}
                    onClick={() => {
                      const next = savedMaps.filter((saved) => saved.id !== entry.id)
                      setSavedMaps(next)
                      storeSavedMaps(next)
                    }}
                  >
                    <Trash2 size={13} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <footer className="studio-export">
          <button
            type="button"
            className="studio-export-button"
            onClick={() => void exportPng()}
            disabled={!map || !!busy || mapSize.width < 2}
          >
            <Download size={15} aria-hidden />{' '}
            {busy ?? `Export ${mode === 'layers' ? 'layers poster' : 'PNG'} · ${preset.width} × ${preset.height}`}
          </button>
          {message && (
            <p className="studio-message" role="status">
              {message}
            </p>
          )}
        </footer>
      </aside>

      <main className="studio-main">
        <PosterPreview
          preset={preset}
          settings={paint}
          grain={theme.grain ?? 0}
          mockup={mode === 'layers' ? 'unframed' : settings.mockup}
          style={style}
          center={initialView.current.center}
          zoom={initialView.current.zoom}
          detail={settings.detail}
          marks={marks}
          attribution={
            city.source === 'openfreemap' ? (
              <>
                <a href="https://openfreemap.org" target="_blank" rel="noreferrer">
                  OpenFreeMap
                </a>{' '}
                ©{' '}
                <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
                  OpenStreetMap contributors
                </a>
                {settings.relief ? ' · Terrain: Mapzen, AWS Open Data' : ''}
              </>
            ) : (
              'Willow Bay is fictional, generated in the browser'
            )
          }
          showWallpaperGuides={tallScreen}
          hidden={mode === 'layers'}
          onMap={setMap}
          onMapSize={setMapSize}
          onMoveEnd={onMoveEnd}
        />
        {mode === 'layers' && (
          <LayerStage
            slices={slices}
            images={images}
            plateWidth={mapSize.width}
            plateHeight={mapSize.height}
            theme={theme}
            view={stack}
            onView={setStack}
            highlight={highlight}
            status={captureStatus}
          />
        )}
      </main>
    </div>
  )
}
